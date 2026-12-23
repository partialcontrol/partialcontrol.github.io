// How the safe sets of the 3D systems are drawn: walls with a soft shine, light faces where they are cut, soft shadows.
// index.html loads this file with the 3D view, and draws the sets in a plainer way if this one cannot run (no WebGL 2).
//
// The light does not depend on the point of view, so it is found once, when the sets are loaded or cut, and turning the
// scene changes nothing in it:
//  - The lamp is a disc: 16 points of it, always the same, each with a map of depths (all in the texture rtA).
//  - The sky: how much of it each point sees, from 64 directions, is kept in the vertices of the surfaces (sky), and for
//    the floor and the faces of a corner cut, in a small texture (flat).
//  - The shadow on the floor is kept in a texture as well (rtF).
// When the sets are cut, the new light is found a little in each frame and comes in gradually.
//
// The picture. Each set is drawn once, and only the normal, the light of the sky and the depth of its nearest wall are kept
// (rtS and rtR). Then the light is put on what is seen, once for each point of the screen (rtC). The faces of a cut do not
// depend on the point of view either: the section of the sets by each plane is a texture (cuts), found when the cut changes.
// Every wall behind the plane adds +1 or -1 to it, and where the sum is not zero that place of the plane is inside the set. The
// texture keeps how much of each of its points is inside, from eight such sums, so that the edges are sharp when they are seen from near.
//
// Sharpness. The lines of sight of each picture are shifted by less than a point of the screen, each time to another place, and
// the picture is joined to the ones before it (rtH). When the scene turns, these are first carried to where their points are
// seen now: nothing moves in the scene, so the distance kept in the last picture tells exactly where. The edges are then as
// smooth, and the thin sheets as sharp, while the scene turns as when it is still, at the cost of one picture each time.
// The faces of the cuts, made of many thin layers, are smoothed inside each picture as well while something moves (share), because the pictures
// before it are of little use for them when it is the cut that moves.
window.PCSets3D=function(o){
const T=o.THREE,R=o.R,V2=T.Vector2,V3=T.Vector3,V4=T.Vector4,M4=T.Matrix4,NL=16,ATL=4,TILE=o.mobile?768:1024,MAP=1024,SKY=64,QUICK=24,BW=2048,FL=512,SEC=o.mobile?1536:2048;
const STILL=24,LONG=32,TURN=9,SHIFTS=16;   // pictures taken once the scene is still; how many of them count, at most, when it is still and while it turns; places of the shifts
const gl=R.getContext();
if(!R.capabilities.isWebGL2||!(gl.getExtension('EXT_color_buffer_float')||gl.getExtension('EXT_color_buffer_half_float')))return null;

// ------------------------------ shaders ------------------------------
// A map of depths is read with textureGrad in Windows: Direct3D allows it anywhere in a shader, and textureLod only in some places
const NEARER=/Windows/.test(navigator.userAgent)?'#define NEARER(m,p) textureGrad(m,p,vec2(0.),vec2(0.))\n':'#define NEARER(m,p) textureLod(m,p,0.)\n';
const COMMON=NEARER+`precision highp float;precision highp int;precision highp sampler2D;precision highp sampler2DShadow;
uniform vec3 uCam;uniform vec4 uCut[3];uniform int uNc,uCorner;   // uCut: normal, towards the side taken away, and offset
bool removed(vec3 p){if(uNc==0)return false;bool a=false,b=true;for(int k=0;k<uNc;k++){bool r=dot(uCut[k].xyz,p)>uCut[k].w;a=a||r;b=b&&r;}return uCorner==1?b:a;}
// distance at which the line c+t d leaves the part taken away, where it meets the face k of the cut; -1 if it does not
float capT(vec3 c,vec3 d,out int k_){k_=-1;if(uNc==0)return -1.;float a=0.,b=1e9;int ka=-1,kb=-1;
  if(uCorner==1){for(int k=0;k<uNc;k++){float s=dot(uCut[k].xyz,d),h=uCut[k].w-dot(uCut[k].xyz,c),t=h/s;if(s>0.){if(t>a){a=t;ka=k;}}else{if(t<b){b=t;kb=k;}}}
    if(kb<0||a>=b||b<=0.)return -1.;k_=kb;return b;}
  for(int k=0;k<uNc;k++){float s=dot(uCut[k].xyz,d),h=uCut[k].w-dot(uCut[k].xyz,c),t=h/s;if(s<0.){if(t>a){a=t;ka=k;}}else{if(t<b)b=t;}}
  if(ka<0||a>=b)return -1.;k_=ka;return a;}
`;
const UNFOLD=`vec3 unfold(vec2 e){vec3 n=vec3(e,1.-abs(e.x)-abs(e.y));if(n.z<0.)n.xy=(1.-abs(n.yx))*vec2(n.x>=0.?1.:-1.,n.y>=0.?1.:-1.);return normalize(n);}
`;
const VERT=`in vec3 position;uniform mat4 uMVP;uniform vec4 uPut;out vec3 vP;void main(){vP=position*uPut.w+uPut.xyz;gl_Position=uMVP*vec4(position,1.);}`;
// The same with the normal, and the light of the sky, which passes from r to g as uF goes from 0 to 1. A vertex may have two normals, one for
// each side of a thin sheet, with the light of each one: the side that looks to the viewer is taken. vE: 1 if other sides meet there as well
const VERTN=two=>UNFOLD+`in vec3 position;in vec${two?4:2} normal;uniform vec3 uCam;uniform mat4 uMVP;uniform vec4 uPut;uniform sampler2D uSky;uniform float uF;out vec3 vP,vN;out float vO,vE;
void main(){vP=position*uPut.w+uPut.xyz;int i=gl_VertexID;vN=unfold(normal.xy);vE=0.;${two?`i*=2;vec3 b=unfold(normal.zw),v=uCam-vP;if(dot(b,v)>dot(vN,v)){vN=b;i++;}vE=float(int(round(normal.x*32767.))&1);`:''}
  vec2 a=texelFetch(uSky,ivec2(i%${BW},i/${BW}),0).rg;vO=mix(a.r,a.g,uF);gl_Position=uMVP*vec4(position,1.);}`;
const QUAD=`in vec3 position;in vec2 uv;out vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`;
const val=v=>({value:v}),list=f=>val(Array.from({length:NL},f));
const U={uCam:val(new V3()),uCut:val([0,1,2].map(()=>new V4())),uNc:val(0),uCorner:val(0),uOut:val(1),uMVP:val(new M4()),uPut:val(new V4(0,0,0,1)),uSky:val(null),uF:val(1),uSec0:val(null),uSec1:val(null),uSec2:val(null),uReg:val([0,1,2].map(()=>new V4())),uFull:val([1,1,1]),
  uGS:val(null),uDS:val(null),uGA:val(null),uDA:val(null),uT:val(null),uTd:val(null),uAcc:val(null),uAtl:val(null),uMap:val(null),uFloor:val(null),uFlat:val(null),
  uL:list(()=>new V3()),uLm:list(()=>new M4()),uLa:list(()=>new M4()),uTurn:val(0),uMany:val(8),uSide:val(new V4()),uDir:val(new V3()),uPos:val(null),uWorld:val(new M4()),uDm:val(new M4()),
  uC:val(new V3()),uRad:val(40),uZ0:val(-30),uSeed:val(0),uPx:val(1),uSize:val(new V2(1,1)),uAll:val(new V2(1,1)),uShowS:val(1),uShowA:val(1),uTr:val(0),uHasT:val(0),uPart:val(0),
  uRayO:val(new V3()),uRayX:val(new V3()),uRayY:val(new V3()),uNf:val(new V2()),uCol:val(null),uWas:val(null),uHis:val(null),uVPP:val(new M4()),uCamP:val(new V3()),
  uSizeP:val(new V2(1,1)),uJ:val(new V2()),uJP:val(new V2()),uMode:val(0),uMax:val(1),uGate:val(1.5),uBlue:val(new V3()),uRed:val(new V3()),uE:val([0,1,2].map(()=>new V3()))};
const raw=(vs,fs,p)=>new T.RawShaderMaterial(Object.assign({glslVersion:T.GLSL3,vertexShader:'precision highp float;precision highp int;precision highp sampler2D;\n'+vs,fragmentShader:COMMON+fs,uniforms:U,side:T.DoubleSide},p));
const FREE={depthTest:false,depthWrite:false},SUM=Object.assign({blending:T.CustomBlending,blendEquation:T.AddEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor,transparent:true},FREE);

// ---- the walls ----
// Normal (two numbers, folded on an octahedron) and light of the sky. At an edge, the normal of the triangle and not the mean of both sides.
// Only the outer side of the walls can be seen, since the faces of the cuts close them: the triangles that turn their back are left out
const WALL=`in vec3 vP,vN;in float vO,vE;out vec4 o;
void wall(){vec3 n=vN,g=cross(dFdx(vP),dFdy(vP));float l=inversesqrt(dot(n,n)),m=inversesqrt(dot(g,g)+1e-30),k=dot(n,g)*l*m,t=k<.45&&vE<.5?1.:smoothstep(.62+.18*vE,.88+.07*vE,k);   // (a triangle that looks elsewhere far from any edge is a tiny fold of the surface, better not seen)
  n=mix(g*m,n*l,t);n/=abs(n.x)+abs(n.y)+abs(n.z);vec2 e=n.z>=0.?n.xy:(1.-abs(n.yx))*vec2(n.x>=0.?1.:-1.,n.y>=0.?1.:-1.);o=vec4(e*.5+.5,vO,1.);}
`;
// of each: vertices with one normal or with two, and which side of the triangles looks outwards
const walls=fs=>[false,true].map(two=>[T.FrontSide,T.BackSide].map(side=>raw(VERTN(two),WALL+fs,{side}))),mWhole=walls('void main(){wall();}'),mCut=walls('void main(){if(removed(vP))discard;wall();}');
const mDepth=[raw(VERT,'out vec4 o;void main(){o=vec4(1.);}',{colorWrite:false}),raw(VERT,'in vec3 vP;out vec4 o;void main(){if(removed(vP))discard;o=vec4(1.);}',{colorWrite:false})];
// the sections: sum over the walls behind the plane, for the safe set (r) and the asymptotic one (g), and what each sum adds to the texture that is kept, where it is inside
const mCount=['s,0.','0.,s'].map(c=>raw(VERT,`uniform float uOut;out vec4 o;void main(){float s=gl_FrontFacing==(uOut>0.)?-1.:1.;o=vec4(${c},0.,0.);}`,SUM));
const mSection=raw(QUAD,`uniform sampler2D uAcc;out vec4 o;void main(){o=vec4(step(.5,texelFetch(uAcc,ivec2(gl_FragCoord.xy),0).rg)*${1/8},0.,1.);}`,SUM);

// ---- light of the sky: for each direction uDir, with the map of depths uMap, what each point gets (r) of what it would get with nothing in front (g) ----
const SEEN=`uniform sampler2DShadow uMap;uniform mat4 uDm;uniform vec3 uDir,uC;uniform float uRad,uZ0;
vec2 seen(vec3 p,vec3 n){float c=dot(n,uDir);if(c<=0.)return vec2(0);float u=uRad/40.;vec3 q=(uDm*vec4(p+n*.10*u,1.)).xyz*.5+.5;
  float k=q.x<=0.||q.y<=0.||q.x>=1.||q.y>=1.?1.:NEARER(uMap,vec3(q.xy,min(q.z-.0012,1.)));return vec2(k*c,c);}
`;
// uPos: the vertices, one in each point of the texture, with the normal packed in the fourth number (see prepare)
const mSkyV=raw(QUAD,UNFOLD+SEEN+`uniform sampler2D uPos;uniform mat4 uWorld;out vec4 o;void main(){vec4 a=texelFetch(uPos,ivec2(gl_FragCoord.xy),0);
  o=vec4(seen((uWorld*vec4(a.xyz,1.)).xyz,unfold(vec2(floor(a.w/4096.),mod(a.w,4096.))/2047.-1.)),0.,0.);}`,SUM);
// places of the small texture: a quarter for the floor and one for the face of each cut, over a square of side 2h. In the plane of a cut
// with the normal n, places are given by two numbers, along axis(n) and along the vector product of n and it
const PLACE=`vec3 axis(vec3 n){return abs(n.z)>.5?vec3(1,0,0):vec3(0,0,1);}
vec2 onto(int k,vec3 p){vec3 n=uCut[k].xyz,a=axis(n);return vec2(dot(p-uC,a),dot(p-uC,cross(n,a)));}
vec3 place(vec2 uv,out vec3 n,out int k){ivec2 q=ivec2(uv*2.);k=q.x+2*q.y;vec2 s=fract(uv*2.)*2.-1.;
  if(k==0){n=vec3(0,0,1);return vec3(uC.xy+s*uRad*2.6,uZ0);}
  n=k<=uNc?uCut[k-1].xyz:vec3(0,0,1);vec3 a=axis(n),b=cross(n,a);float w=k<=uNc?uCut[k-1].w:0.;vec3 p=uC+(a*s.x+b*s.y)*uRad*1.05;return p+n*(w-dot(n,p));}
vec2 where_(int k,vec3 p){vec2 s=k==0?(p.xy-uC.xy)/(uRad*2.6):onto(k-1,p)/(uRad*1.05);return (vec2(float(k%2),float(k/2))+clamp(s*.5+.5,.004,.996))*.5;}
`;
const mSkyF=raw(QUAD,SEEN+PLACE+`in vec2 vUv;out vec4 o;void main(){vec3 n;int k;vec3 p=place(vUv,n,k);o=vec4(seen(p,n),0.,0.);}`,SUM);
// what is seen now of that light (r), and the one that has just been found (g)
const mPair=raw(QUAD,`uniform sampler2D uSky,uAcc;uniform float uF;out vec4 o;void main(){ivec2 q=ivec2(gl_FragCoord.xy);vec2 a=texelFetch(uSky,q,0).rg,s=texelFetch(uAcc,q,0).rg;o=vec4(mix(a.r,a.g,uF),s.g>1e-4?s.r/s.g:0.,0.,1.);}`,FREE);

// ---- light of the lamp ----
const LAMP=`#define TILE ${TILE}.
#define TEX ${(1024/TILE).toFixed(4)}
uniform sampler2DShadow uAtl;uniform mat4 uLm[16];
float reach(int i,vec3 p,float s){vec3 q=(uLm[i]*vec4(p,1.)).xyz*.5+.5;if(q.x<=0.||q.y<=0.||q.x>=1.||q.y>=1.)return 1.;   // does the point i of the lamp reach p
  return NEARER(uAtl,vec3((vec2(float(i%4),float(i/4))+clamp(q.xy+(i%2==0?vec2(1.):vec2(1.,-1.))*(.7*s)/TILE,1./TILE,1.-1./TILE))/4.,min(q.z-.0014*TEX,1.)));}
`;
const mFloor=raw(QUAD,LAMP+`uniform vec3 uC;uniform float uRad,uZ0;uniform int uMany;in vec2 vUv;out vec4 o;void main(){vec3 p=vec3(uC.xy+(vUv*2.-1.)*uRad*2.6,uZ0);float s=0.;
  for(int j=0;j<8*uMany;j++){int i=j/4,k=j%4;float r=sqrt((float(k)+.5)/4.)*uRad*.045,a=float(i)*1.7+2.39996*float(k);s+=reach(i,p+vec3(r*cos(a),r*sin(a),0.),k%2==0?1.:-1.);}o=vec4(s/64.);}`,FREE);

// ---- the light on what is seen. The result: the colour and the distance (negative for trajectories and names, 3e4 where there is nothing) ----
// uMany is 8 always: Direct3D takes seconds to prepare a loop when it knows its length, because it writes it out turn by turn
const MAIN=`in vec2 vUv;out vec4 o;uniform sampler2D uGS,uDS,uGA,uDA,uT,uTd,uFloor,uFlat,uSec0,uSec1,uSec2;uniform vec4 uReg[3];uniform float uFull[3];uniform vec3 uRayO,uRayX,uRayY,uC,uBlue,uRed,uE[3];uniform float uRad,uZ0,uSeed,uPx,uF;uniform sampler2DShadow uAtl;uniform mat4 uLa[16];uniform vec4 uSide;uniform int uTurn,uMany;
uniform vec2 uSize,uAll,uNf;uniform int uShowS,uShowA,uTr,uHasT,uPart;
#define TX(s) texelFetch(s,ivec2(gl_FragCoord.xy),0)
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
float grain(vec3 p,float e){vec3 k=1.-smoothstep(vec3(.9),vec3(1.7),e*vec3(6.,13.,27.));float s=.5;   // e: size of a point of the screen; what is finer than that is not seen
  if(k.x>0.)s+=.5*k.x*(vn(p*6.)-.5);if(k.y>0.)s+=.3*k.y*(vn(p*13.)-.5);if(k.z>0.)s+=.2*k.z*(vn(p*27.)-.5);return s;}
// Lights and tones: those of the plain drawing of the page (MeshPhongMaterial of three.js, with its film curve)
const vec3 KEY=vec3(.867,.933,1.)*.95,FILL=vec3(.6,.667,.8)*.3,RIM=vec3(.6,.733,.933)*.3,SKYC=vec3(.667,.733,.867)*.35,LOW=vec3(.4,.467,.533)*.35;
const vec3 L=vec3(.6097,-.2710,.7452),F=vec3(-.5959,.6810,.4257),B=vec3(-.5657,-.4243,-.7071),BACK=vec3(.855,.880,.913);
const float SHINE=26.,SPEC=.12;
// the light of the lamp on a face with the normal n: each picture uses eight of its points, or four if the sets are veils, not the same ones in
// neighbouring points of the screen nor in the next picture. uLa: from the scene to the maps
float lamp(vec3 p,vec3 n){float c=dot(n,L),s=0.;if(c<-.045)return 0.;p+=n*(.10*TEX/40.)*uRad;
#ifdef VEIL
  const int m=4;
#else
  const int m=2;
#endif
  ivec2 g=ivec2(gl_FragCoord.xy);int o=(g.x+g.y*(m/2)+uTurn)%m;
  for(int j=0;j<2*uMany/m;j++){int i=m*j+o;vec3 q=(uLa[i]*vec4(p,1.)).xyz;s+=NEARER(uAtl,vec3(q.xy+((j&1)==0?uSide.xy:uSide.zw),q.z));}
  return s*float(m)/16.*(c>.045?c:(c+.045)*(c+.045)/.18);}
vec3 film(vec3 c){c*=1.1/.6;c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;
  c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);}
float gloss(float c,float nv,float vl){if(c<=0.)return 0.;float r=inversesqrt(2.+2.*vl),b=(1.+vl)*r;return c*mix(exp2((-5.55473*b-6.98316)*b),1.,SPEC)*(.25*(SHINE*.5+1.))*pow(clamp((nv+c)*r,0.,1.),SHINE);}   // c, nv, vl: cosines between normal, light and view
// shine: strength and colour of the highlights. The asymptotic set is nearly matt: on its narrow sheets, made of small triangles, white
// highlights jump from one to the next and look like faded paint
vec3 wall(vec3 col,vec3 shine,vec3 n,vec3 v,float s,float open){float a=mix(.55,1.,open),nv=dot(n,v),k=dot(n,L),f=dot(n,F),b=dot(n,B);
  vec3 D=KEY*s+a*(mix(LOW,SKYC,.5*n.z+.5)+FILL*max(f,0.)+RIM*max(b,0.));
  return film(col*D+shine*(KEY*gloss(k,nv,dot(v,L))*min(s/max(k,.05),1.)+a*(FILL*gloss(f,nv,dot(v,F))+RIM*gloss(b,nv,dot(v,B)))));}
vec3 clay(vec3 col,vec3 p,vec3 n,float s,float open){vec3 x=col*(.88+.2*grain((p-uC)*56./uRad,uPx*distance(p,uCam)*56./uRad))*(vec3(2.7,2.59,2.43)*s+(uE[0]+n.z*(uE[1]+n.z*uE[2]))*open+.38)*.42;   // light clay, for the faces of the cut
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
vec3 lin(vec3 s){return mix(s/12.92,pow((s+.055)/1.055,vec3(2.4)),step(.04045,s));}
`+UNFOLD+PLACE+`
float kept(int k,vec3 p){vec2 a=textureLod(uFlat,where_(k,p),0.).rg;return mix(a.r,a.g,uF);}
// how much of the place s of the plane k is inside the safe set (r) and the asymptotic one (g)
vec2 inside(int k,vec2 s){s=(s-uReg[k].xy)*uReg[k].zw;if(s.x<0.||s.y<0.||s.x>1.||s.y>1.)return vec2(0);return (k==0?textureLod(uSec0,s,0.):k==1?textureLod(uSec1,s,0.):textureLod(uSec2,s,0.)).rg*uFull[k];}
// how much of the point of the screen each set takes in the plane k, from four places of it. z: the place of its centre in the plane; D: its line of sight
vec2 share(int k,vec2 z,vec3 D){vec3 n=uCut[k].xyz,x=D+uRayX/uSize.x,y=D+uRayY/uSize.y;float h=uCut[k].w-dot(n,uCam);
  vec2 a=onto(k,uCam+x*(h/dot(n,x)))-z,b=onto(k,uCam+y*(h/dot(n,y)))-z,e=vec2(.125,.375),s=vec2(0);
  for(int j=0;j<uMany/2;j++){s+=step(.45,inside(k,z+e.x*a+e.y*b));e=vec2(-e.y,e.x);}return .25*s;}
// the background (id: -1), the floor (0), and the walls of the safe set (1) and of the asymptotic one (2). g: normal and light of the sky of a wall
vec3 shade(int id,float t,vec4 g,vec3 d){vec3 p=uCam+d*t,v=-d;
  if(id<0)return BACK;
  if(id==0){float r=length(p.xy-uC.xy)/uRad;   // the floor is only seen by the shadow that falls on it
    return BACK*mix(vec3(1),mix(vec3(.50,.54,.60),vec3(1),textureLod(uFloor,(p.xy-uC.xy)/(uRad*5.2)+.5,0.).r)*mix(.72,1.,kept(0,p)),1.-smoothstep(1.3,2.5,r));}
  vec3 n=unfold(g.xy*2.-1.);float a=dot(n,v);if(a<0.)n=normalize(n-1.02*a*v);
  return wall(id==1?uBlue:uRed,id==1?vec3(1):vec3(.16,.07,.05),n,v,lamp(p,n),g.z);}
// the face of the cut k at its place z, where red is the part that belongs to the asymptotic set. (Nothing stands in front of the face of a plain cut; in a
// corner, the other faces do.) Its rim is rounded: near it the normal leans outwards
vec3 face(float red,float t,int k,vec2 z,vec3 d){vec3 p=uCam+d*t,n=uCut[k].xyz,m=n;
  vec2 q=vec2(0);float w=0.,a0=19.2*uSeed,y=uPx*t,h=min(max(.0065*uRad,1.6*y),40.*uSize.y/900.*y);
  for(int j=0;j<uMany;j++){float a=a0+2.39996*float(j);vec2 e=sqrt((float(j)+.5)/8.)*vec2(cos(a),sin(a)),i=inside(k,z+e*h);float u=(uShowS==0?i.g:i.r)>.45?0.:1.;q+=u*e;w+=u;}
  float l=length(q);if(l>1e-3){vec3 a=axis(n);m=normalize(n+(a*q.x+cross(n,a)*q.y)/l*1.1*min(1.,w*.275));}
  return clay(mix(vec3(.40,.60,.88),vec3(.90,.27,.14),red),p,m,max(dot(m,L),0.)*(uCorner==1?min(lamp(p,n)/max(dot(n,L),.05),1.):1.),uCorner==1?kept(k+1,p):1.);}
void main(){
  vec3 d=uRayO+vUv.x*uRayX+vUv.y*uRayY,K=vec3(0),c;float len=length(d);d/=len;
  vec4 gb=TX(uGS),gr=TX(uGA);float zb=TX(uDS).r,zr=TX(uDA).r,tb=1e9,tr=1e9,tg=1e9,tt=1e9,ka=0.;int k;
  if(zb<1.)tb=len*uNf.x/(uNf.y-zb);if(zr<1.)tr=len*uNf.x/(uNf.y-zr);
  // the face of the cut: the part of this point of the screen that belongs to the safe set (in_.r) and to the asymptotic one, that is inside it (in_.g)
  float tc=capT(uCam,d,k);vec2 z=vec2(0),in_=z;
  if(tc>0.){z=onto(k,uCam+d*tc);if(uPart==1)in_=share(k,z,d*len);else in_=step(.45,inside(k,z));in_*=vec2(uShowS==1&&tc<min(tb,tr)+.05,uShowA==1&&tc<tr+.05);}
  tr-=.055;   // the red surface runs along the blue one and is taken a hair nearer
  if(d.z<0.&&uCam.z>uZ0){tg=(uZ0-uCam.z)/d.z;if(length(uCam.xy+d.xy*tg-uC.xy)>2.5*uRad)tg=1e9;}
  if(uHasT==1){float z=TX(uTd).r;vec4 q=TX(uT);if(z<1.&&q.a>.01){tt=len*uNf.x/(uNf.y-z);K=lin(q.rgb/q.a);ka=q.a;}}   // trajectories and names
  float t=tg;int id=tg<1e8?0:-1;
#ifndef VEIL
  vec4 g=gb;if(tb<t){t=tb;id=1;}if(tr<t){t=tr;id=2;g=gr;}
  float a=max(in_.r,in_.g);c=vec3(0);if(a<.99)c=(1.-a)*shade(id,t,g,d);if(a>.01)c+=a*face(in_.g/a,tc,k,z,d);if(a>.45)t=tc;
  if(tt<t)c=mix(c,K,ka);
#else
  // with a trajectory on, the nearest wall of each set is a veil, thinner over the trajectory itself: first the floor, then the wall that is farther, and then the other
  bool iB=in_.r>.45,iR=in_.g>.45;if(iR)tr=tc-1e-3;else if(iB&&tr>tc)tr=1e9;if(iB)tb=tc;
  bool a=tt<t,rf=tr<tb;float q=a?mix(1.,.45,ka):1.;c=vec3(0);
  for(int i=0;i<uMany/2-1;i++){bool blue=(i==1)==rf;float y=blue?tb:tr;if(i==0)y=t;else if(y>=min(tt,tg))continue;
    vec3 x=i>0&&(blue?iB:iR)?face(blue?0.:1.,y,k,z,d):shade(i==0?id:blue?1:2,y,blue?gb:gr,d);c=i==0?x:mix(c,x,(blue?.30:.40)*q);if(i==0&&a)c=mix(c,K,ka);}
  t=tr<1e8?min(tr,tg):min(tb,tg);   // (what is seen best of what there is at each point)
#endif
  o=vec4(clamp(c,0.,1.),tt<1e8&&ka>.3&&(uTr==1||tt<t)?-tt:min(t,3e4));}
`;
const mShade=['','#define VEIL\n'].map(d=>raw(QUAD,LAMP.slice(0,LAMP.indexOf('uniform'))+d+MAIN,FREE));

// ---- the new picture joined to the ones before it ----
// uJ: shift of the lines of sight, in points of the picture; uMode: 0, there is nothing before; 1, something moves; 2, all is still.
// The fourth number of the result says how many pictures it is worth
const mBlend=raw(QUAD,`out vec4 o;uniform sampler2D uCol,uWas,uHis;uniform mat4 uVPP;uniform vec3 uCamP,uRayO,uRayX,uRayY;uniform vec2 uSize,uSizeP,uAll,uJ,uJP;uniform int uMode,uTr;uniform float uMax,uRad,uGate;
#define AT(x,y) texelFetch(uCol,ivec2(x,y),0)
// the new picture at q, a place between its points
vec3 soft(vec2 q){q-=.5;vec2 f=fract(q);ivec2 m=ivec2(uSize)-1,a=ivec2(floor(q)),b=min(a+1,m);a=max(a,0);return mix(mix(AT(a.x,a.y).rgb,AT(b.x,a.y).rgb,f.x),mix(AT(a.x,b.y).rgb,AT(b.x,b.y).rgb,f.x),f.y);}
// the last one at p, a place between the points of the screen (Catmull-Rom)
vec4 was(vec2 p){p*=uAll;vec2 c=floor(p-.5)+.5,f=p-c,a=f*(-.5+f*(1.-.5*f)),b=1.+f*f*(-2.5+1.5*f),e=f*(.5+f*(2.-1.5*f)),g=f*f*(-.5+.5*f),m=b+e,x=(c-1.)/uAll,z=(c+2.)/uAll,y=(c+e/m)/uAll;
  vec4 r=textureLod(uHis,y,0.)*(m.x*m.y)+textureLod(uHis,vec2(y.x,x.y),0.)*(m.x*a.y)+textureLod(uHis,vec2(x.x,y.y),0.)*(a.x*m.y)+textureLod(uHis,vec2(z.x,y.y),0.)*(g.x*m.y)+textureLod(uHis,vec2(y.x,z.y),0.)*(m.x*g.y);
  return r/(m.x*m.y+m.x*a.y+a.x*m.y+g.x*m.y+m.x*g.y);}
// what is seen in the point at of the picture, at the distance t, is P in the scene. How much it has moved on the screen since the last picture, and whether it could be seen
vec3 moved(vec2 at,float t,out vec3 P){vec2 u=(at+.5+uJ)/uSize;P=uRayO+u.x*uRayX+u.y*uRayY;P=uCam+P*(t*inversesqrt(dot(P,P)));vec4 z=uVPP*vec4(P,1.);return vec3(z.xy/z.w*.5+.5-u,z.w);}
void main(){
  // c: the nearest point of the new picture; k: what it counts, 1 if it falls inside this one
  vec2 uv=gl_FragCoord.xy/uAll,q=uv*uSize-uJ;ivec2 m=ivec2(uSize)-1,i=clamp(ivec2(floor(q)),ivec2(0),m),a=max(i-1,0),b=min(i+1,m);vec4 c=AT(i.x,i.y);vec3 P,d;
  vec2 e=abs(vec2(i)+.5-q)*uAll/uSize;float k=clamp(2.-2.*max(e.x,e.y),.1,1.);
  if(uMode==2){vec4 h=texelFetch(uHis,ivec2(gl_FragCoord.xy),0);o=vec4(mix(h.rgb,c.rgb,k/(h.a+k)),min(h.a+k,uMax));return;}
  if(uMode==0){o=vec4(soft(q),1.);return;}
  vec4 n[8];n[0]=AT(a.x,i.y);n[1]=AT(b.x,i.y);n[2]=AT(i.x,a.y);n[3]=AT(i.x,b.y);
  vec4 lo=min(c,min(min(n[0],n[1]),min(n[2],n[3]))),hi=max(c,max(max(n[0],n[1]),max(n[2],n[3])));vec3 w=hi.rgb-lo.rgb;
  if(lo.a>2.9e4){o=vec4(c.rgb,uMax);return;}   // nothing but the background
  float g=.01+.05*c.g;   // a difference that is hardly seen
  if(lo.a>0.&&hi.a<2.9e4&&max(w.r,max(w.g,w.b))<2.*g){   // no edge near, neither now nor in the last picture: most points are so
    d=moved(vec2(i),c.a,P);vec2 p=uv+d.xy;if(d.z>0.&&min(p.x,p.y)>0.&&max(p.x,p.y)<1.){
      vec4 h=textureLod(uHis,p,0.);w=h.rgb-c.rgb;if(max(abs(w.r),max(abs(w.g),abs(w.b)))<g){float t=min(h.a,uMax);if(uTr==1)w=clamp(w,-.012,.012);o=vec4(c.rgb+w*t/(t+k),t+k);return;}}}   // (behind a veil something else is seen, that has moved in another way)
  // The nearest thing round this place, and its point (at): a line before anything else, and this point if it is on a line. Mean, spread and limits of the colours round it
  n[4]=AT(a.x,a.y);n[5]=AT(b.x,a.y);n[6]=AT(a.x,b.y);n[7]=AT(b.x,b.y);
  vec3 s1=c.rgb,s2=c.rgb*c.rgb,m1=c.rgb,m2=c.rgb;float near=c.a<0.?-c.a-1e4:c.a,far=min(c.a,0.);int at=8;
  for(int j=0;j<8;j++){vec4 v=n[j];s1+=v.rgb;s2+=v.rgb*v.rgb;m1=min(m1,v.rgb);m2=max(m2,v.rgb);far=min(far,v.a);float t=v.a<0.?-v.a-1e4:v.a;if(t<near&&c.a>0.){near=t;at=j;}}
  bool line=near<0.;if(line)near+=1e4;if(near>2.9e4){o=vec4(c.rgb,uMax);return;}
  ivec2 y=i;if(at<8){if(at==0||at==4||at==6)y.x=a.x;if(at==1||at==5||at==7)y.x=b.x;if(at==2||at==4||at==5)y.y=a.y;if(at==3||at==6||at==7)y.y=b.y;}
  // where this place was in the last picture (p), if it was there
  d=moved(vec2(y),near,P);vec2 p=uv+d.xy;if(d.z<=0.||min(p.x,p.y)<=0.||max(p.x,p.y)>=1.){o=vec4(soft(q),1.);return;}
  // was that thing in sight then, or behind something else?
  float t=distance(P,uCamP),l1=1e9,l2=0.,tol=.0015*(t+uRad);ivec2 r=ivec2(floor((d.xy+(vec2(y)+.5+uJ)/uSize)*uSizeP-uJP-.5)),M=ivec2(uSizeP)-1;
  for(int j=0;j<4;j++){float s=abs(texelFetch(uWas,clamp(r+ivec2(j%2,j/2),ivec2(0),M),0).a);l1=min(l1,s);l2=max(l2,s);}
  bool seen=line||t>l1-tol&&t<l2+tol;
  // the colours that there were are kept within those that are seen now round this place
  vec4 h=was(p);s1/=9.;vec3 sd=sqrt(max(s2/9.-s1*s1,0.))*(seen?uGate:.6*uGate);m1=max(m1,s1-sd);m2=min(m2,s1+sd);s1=.5*(m1+m2);vec3 v=h.rgb-s1,u=abs(v)/(.5*(m2-m1)+.002);
  float x=uMax;if(line&&-far-near>.005*near){vec3 Q;x=mix(uMax,2.,smoothstep(.3,1.,length((moved(vec2(y),-far,Q).xy-d.xy)*uAll)));}   // (few pictures where two lines at different distances meet, if each one has moved in its own way on the screen)
  x=clamp(h.a,0.,seen?x:1.);
  o=vec4(mix(s1+v/max(1.,max(u.x,max(u.y,u.z))),x<3.?mix(soft(q),c.rgb,x/3.):c.rgb,k/(x+k)),x+k);}`,FREE);
const mShow=raw(QUAD,`out vec4 o;uniform sampler2D uAcc;void main(){vec3 c=clamp(texelFetch(uAcc,ivec2(gl_FragCoord.xy),0).rgb,0.,1.);
  c=mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));float n=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);o=vec4(c+(n-.5)/255.,1.);}`,FREE);

// ------------------------------ targets ------------------------------
const NEAR={minFilter:T.NearestFilter,magFilter:T.NearestFilter,generateMipmaps:false,stencilBuffer:false},LIN={minFilter:T.LinearFilter,magFilter:T.LinearFilter},BYTE={type:T.UnsignedByteType};
function target(w,h,p,depth){const t=new T.WebGLRenderTarget(w,h,Object.assign({type:T.HalfFloatType,format:T.RGBAFormat,depthBuffer:!!depth},NEAR,p));if(depth)t.depthTexture=new T.DepthTexture(w,h,T.UnsignedIntType);return t;}
const texture=(t,f)=>{R.setRenderTarget(t);R.state.bindTexture(gl.TEXTURE_2D,R.properties.get(f(t)).__webglTexture);};
// a map of depths that is read as the answer, between 0 and 1, to whether a point is nearer than what it keeps
function mapTarget(w){const t=target(w,w,Object.assign({format:T.RedFormat},BYTE)),d=t.depthTexture=new T.DepthTexture(w,w,T.UnsignedIntType,undefined,undefined,undefined,T.LinearFilter,T.LinearFilter);t.depthBuffer=true;texture(t,()=>d);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_FUNC,gl.LEQUAL);R.state.unbindTexture();R.setRenderTarget(null);return t;}
// the walls of a set: numbers of 10, 10, 10 and 2 bits, which three.js cannot ask for, and the depth
function wallTarget(w,h){const t=target(w,h,BYTE,true);texture(t,t=>t.texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB10_A2,w,h,0,gl.RGBA,gl.UNSIGNED_INT_2_10_10_10_REV,null);R.state.unbindTexture();R.setRenderTarget(null);return t;}
const drop=l=>l.forEach(t=>{if(t){if(t.depthTexture)t.depthTexture.dispose();t.dispose();}});
let W=0,H=0,rtS,rtR,rtT,rtC=[],rtH=[];
const rtA=mapTarget(TILE*ATL),rtM=mapTarget(MAP),rtF=target(FL/2,FL/2,Object.assign({format:T.RedFormat},BYTE,LIN));
U.uAtl.value=rtA.depthTexture;U.uMap.value=rtM.depthTexture;U.uFloor.value=rtF.texture;
function size(){
  const w=R.domElement.width,h=R.domElement.height;if(w===W&&h===H)return false;
  drop([rtS,rtR,rtT,...rtC,...rtH]);W=w;H=h;rtS=wallTarget(w,h);rtR=wallTarget(w,h);
  rtT=target(w,h,{type:T.UnsignedByteType,encoding:T.sRGBEncoding},true);rtC=[target(w,h),target(w,h)];rtH=[target(w,h,LIN),target(w,h,LIN)];U.uAll.value.set(w,h);return true;
}
// what is kept of the light of the sky: sum: in the making; two: what is shown, from its first number to the second one; spare
const twoTarget=(w,h,p,f)=>{const t=target(w,h,Object.assign({format:T.RGFormat},BYTE,p));t.texture.internalFormat=f||'RG8';return t;};   // two numbers for each point
const keep=(w,h,p)=>({w,h,sum:target(w,h),two:twoTarget(w,h,p),spare:twoTarget(w,h,p)});
// until the light has been found, everything gets it whole
function bright(k){const c=R.getClearColor(new T.Color()),a=R.getClearAlpha();R.setClearColor(0xffffff,1);R.setRenderTarget(k.two);R.clear();R.setRenderTarget(null);R.setClearColor(c,a);}
const flat=keep(FL,FL,LIN);
// the sections of the sets by the planes of the cuts (see section). reg: the part of the plane that the texture covers; n: its points in each direction; m: how many sums it has
const cuts=[0,1,2].map(i=>({i,t:null,key:'',n:0,m:0,reg:[0,0,0,0]}));let sum=null;

// ------------------------------ sets ------------------------------
const none=new T.BufferGeometry(),qScene=new T.Scene(),quad=new T.Mesh(new T.PlaneGeometry(2,2),mShow),qCam=new T.Camera(),lc=new T.PerspectiveCamera(),oc=new T.OrthographicCamera(-1,1,1,-1,0,1);
quad.frustumCulled=false;qScene.add(quad);
const holder=()=>{const m=new T.Mesh(none,mShow),s=new T.Scene();m.frustumCulled=false;m.matrixAutoUpdate=false;s.add(m);s.autoUpdate=false;return{m,s,src:null,id:0,sky:null,pos:null,turn:1};};
const safe=holder(),asym=holder();
// The surface as it is drawn: one vertex for each place of space (the files repeat them), or one for each side where it has an edge or is a
// sheet with no thickness; smooth normals; and the triangles in the order that spares most work to the graphics card
const PART=.2,OPP=-.5;   // sides much smaller than the largest one of their place; cosine between sides that look opposite ways
function prepare(g){
  const p=g.attributes.position.array,x=g.index.array,nV=p.length/3,b=new Int32Array(p.buffer,p.byteOffset,p.length),id=new Int32Array(nV);let z=1;while(z<2*nV)z<<=1;
  const tab=new Int32Array(z).fill(-1),first=new Int32Array(nV);let N=0,F=0,vol=0;
  for(let i=0;i<nV;i++){const X=b[3*i],Y=b[3*i+1],Z=b[3*i+2];let h=(Math.imul(X,73856093)^Math.imul(Y,19349663)^Math.imul(Z,83492791));h=(h^(h>>>15))&(z-1);
    for(;;){const j=tab[h];if(j<0){tab[h]=N;first[N]=i;id[i]=N++;break;}const k=3*first[j];if(b[k]===X&&b[k+1]===Y&&b[k+2]===Z){id[i]=j;break;}h=(h+1)&(z-1);}}
  let P=new Float32Array(3*N);for(let i=0;i<N;i++){const k=3*first[i];P[3*i]=p[k];P[3*i+1]=p[k+1];P[3*i+2]=p[k+2];}
  // fn: normal of each triangle, as long as twice its area (len, with a minus sign if it is so narrow that its normal means nothing)
  let ix=new Uint32Array(x.length);const fn=new Float32Array(x.length),len=new Float32Array(x.length/3);
  for(let i=0;i<x.length;i+=3){const A=id[x[i]],B=id[x[i+1]],C=id[x[i+2]];if(A===B||B===C||C===A)continue;
    const a=3*A,c=3*B,d=3*C,k=3*F,ux=P[c]-P[a],uy=P[c+1]-P[a+1],uz=P[c+2]-P[a+2],vx=P[d]-P[a],vy=P[d+1]-P[a+1],vz=P[d+2]-P[a+2],wx=vx-ux,wy=vy-uy,wz=vz-uz;
    const X=uy*vz-uz*vy,Y=uz*vx-ux*vz,Z=ux*vy-uy*vx,l=Math.sqrt(X*X+Y*Y+Z*Z),m=Math.max(ux*ux+uy*uy+uz*uz,vx*vx+vy*vy+vz*vz,wx*wx+wy*wy+wz*wz);
    ix[k]=A;ix[k+1]=B;ix[k+2]=C;fn[k]=X;fn[k+1]=Y;fn[k+2]=Z;vol+=P[a]*X+P[a+1]*Y+P[a+2]*Z;len[F++]=l>.06*m?l:-l;}
  const E=3*F;ix=ix.subarray(0,E);if(vol<0)for(let i=0;i<E;i++)fn[i]=-fn[i];   // the normals turn outwards
  // the corners of the triangles that meet at each place
  const round=n=>{const s=new Uint32Array(n+1),at=new Uint32Array(E);for(let i=0;i<E;i++)s[ix[i]+1]++;for(let i=0;i<n;i++)s[i+1]+=s[i];const w=s.slice();for(let i=0;i<E;i++)at[w[ix[i]]++]=i;return[s,at];};
  let[start,at]=round(N);
  // sides: those that look about the same way share a vertex
  const COS=.82,from=[],q=new Float64Array(12);let side=new Uint8Array(256);
  for(let v=0;v<N;v++){const s=start[v],n=start[v+1]-s;let X=0,Y=0,Z=0;
    for(let k=0;k<n;k++){const f=3*((at[s+k]/3)|0);X+=fn[f];Y+=fn[f+1];Z+=fn[f+2];}
    const l=Math.sqrt(X*X+Y*Y+Z*Z);let one=l>0,G=0;
    for(let k=0;one&&k<n;k++){const t=(at[s+k]/3)|0,f=3*t,h=len[t];if(h>0&&X*fn[f]+Y*fn[f+1]+Z*fn[f+2]<COS*l*h)one=false;}
    if(one)continue;
    if(n>side.length)side=new Uint8Array(2*n);
    for(side.fill(255,0,n);G<4;G++){let best=-1,m=0;for(let k=0;k<n;k++)if(side[k]===255){const h=len[(at[s+k]/3)|0];if(h>m){m=h;best=k;}}   // the largest one that is left begins a side
      if(best<0)break;
      const f=3*((at[s+best]/3)|0);let a=fn[f]/m,b=fn[f+1]/m,c=fn[f+2]/m;
      for(let r=0;r<2;r++){let A=0,B=0,C=0;for(let k=0;k<n;k++)if(side[k]===255||side[k]===G){const t=(at[s+k]/3)|0,f=3*t,h=len[t];
          if(h>0&&a*fn[f]+b*fn[f+1]+c*fn[f+2]>COS*h||k===best){side[k]=G;A+=fn[f];B+=fn[f+1];C+=fn[f+2];}else side[k]=255;}
        const h=Math.sqrt(A*A+B*B+C*C)||1;a=A/h;b=B/h;c=C/h;}
      q[3*G]=a;q[3*G+1]=b;q[3*G+2]=c;}
    if(G<2)continue;
    for(let k=0;k<n;k++){let j=side[k];if(j===255){const f=3*((at[s+k]/3)|0);let m=-1e30;for(let i=0;i<G;i++){const w=q[3*i]*fn[f]+q[3*i+1]*fn[f+1]+q[3*i+2]*fn[f+2];if(w>m){m=w;j=i;}}}
      if(j>0)ix[at[s+k]]=N+from.length+j-1;}
    for(let j=1;j<G;j++)from.push(v);}
  const N0=N;if(from.length){const Q=new Float32Array(3*(N+from.length));Q.set(P);from.forEach((v,i)=>{const k=3*(N+i);Q[k]=P[3*v];Q[k+1]=P[3*v+1];Q[k+2]=P[3*v+2];});P=Q;N+=from.length;}
  // normals: the mean of those of the triangles around, averaged again with their neighbours, but not across an edge
  const area=new Float32Array(N);let n=new Float32Array(3*N);const unit=()=>{for(let i=0;i<n.length;i+=3){const l=1/(Math.sqrt(n[i]*n[i]+n[i+1]*n[i+1]+n[i+2]*n[i+2])||1);n[i]*=l;n[i+1]*=l;n[i+2]*=l;}};
  for(let i=0;i<E;i+=3)for(let k=0;k<3;k++){const a=3*ix[i+k];n[a]+=fn[i];n[a+1]+=fn[i+1];n[a+2]+=fn[i+2];area[ix[i+k]]+=Math.abs(len[i/3]);}
  unit();
  for(let k=0;k<4;k++){const s=new Float32Array(n),o_=n;
    for(let f=0;f<E;f+=3){const a=3*ix[f],c=3*ix[f+1],d=3*ix[f+2],ax=o_[a],ay=o_[a+1],az=o_[a+2],cx=o_[c],cy=o_[c+1],cz=o_[c+2],dx=o_[d],dy=o_[d+1],dz=o_[d+2];
      if(ax*cx+ay*cy+az*cz>.8){s[a]+=cx;s[a+1]+=cy;s[a+2]+=cz;s[c]+=ax;s[c+1]+=ay;s[c+2]+=az;}
      if(cx*dx+cy*dy+cz*dz>.8){s[c]+=dx;s[c+1]+=dy;s[c+2]+=dz;s[d]+=cx;s[d+1]+=cy;s[d+2]+=cz;}
      if(dx*ax+dy*ay+dz*az>.8){s[d]+=ax;s[d+1]+=ay;s[d+2]+=az;s[a]+=dx;s[a+1]+=dy;s[a+2]+=dz;}}
    n=s;unit();}
  // Where many places have several sides, as in sets made of thin sheets, a vertex for each one would be too many vertices: two sides that look opposite
  // ways then share one (own: the vertex of each side; one, other: its two sides), since only one of them can be seen, and the sides that are much smaller than
  // the largest one of their place go with that which looks most like them (more: there is one of these, and the triangles take their own normal)
  const two=from.length>.35*N0,own=two?new Int32Array(N):null,one=[],other=[],more=[];
  if(two){const c=(a,b)=>n[3*a]*n[3*b]+n[3*a+1]*n[3*b+1]+n[3*a+2]*n[3*b+2];let i=0;
    for(let v=0;v<N0;v++){const w=[v],m0=one.length;while(i<from.length&&from[i]===v)w.push(N0+i++);if(w.length>1)w.sort((a,b)=>area[b]-area[a]);
      const big=area[w[0]]*PART;
      for(let j=0;j<w.length;j++){const a=w[j];if(a<0||j&&area[a]<big)continue;let b=-1;for(let k=j+1;k<w.length;k++)if(w[k]>=0&&area[w[k]]>=big&&c(a,w[k])<OPP){b=k;break;}
        own[a]=one.length;w[j]=-1;if(b>=0){own[w[b]]=one.length;other.push(w[b]);more.push(c(a,w[b])>-.9?1:0);w[b]=-1;}else{other.push(a);more.push(0);}one.push(a);}
      for(const a of w)if(a>=0){let k=m0,m=-2;for(let j=m0;j<one.length;j++){const q=Math.max(c(a,one[j]),c(a,other[j]));if(q>m){m=q;k=j;}}own[a]=k;more[k]=1;}}
    for(let i=0;i<E;i++)ix[i]=own[ix[i]];N=one.length;}
  // order: triangles that share vertices one after another (Sander, Nehab and Barczak, 2007), and the vertices as they are met
  [start,at]=round(N);const MEM=24,live=new Int32Array(N),seen=new Int32Array(N),out=new Uint8Array(F),iy=new Uint32Array(E),stack=new Int32Array(E);let e=0,sp=0,time=MEM+1,cur=0,v=0;
  for(let i=0;i<N;i++)live[i]=start[i+1]-start[i];
  while(v>=0){const e0=e;
    for(let k=start[v];k<start[v+1];k++){const t=(at[k]/3)|0;if(out[t])continue;out[t]=1;for(let j=3*t;j<3*t+3;j++){const w=ix[j];iy[e++]=w;stack[sp++]=w;live[w]--;if(time-seen[w]>MEM)seen[w]=time++;}}
    let m=-1;v=-1;for(let k=e0;k<e;k++){const w=iy[k];if(live[w]>0){const a=time-seen[w]+2*live[w]<=MEM?time-seen[w]:0;if(a>m){m=a;v=w;}}}
    if(v<0){while(sp>0&&v<0){const w=stack[--sp];if(live[w]>0)v=w;}while(v<0&&cur<N){if(live[cur]>0)v=cur;cur++;}}}
  // what goes to the card. The normals are folded on an octahedron, in two numbers. t: the texture with the sides, place and normal (one after another those of the same vertex)
  const no=new Int32Array(N).fill(-1),S=two?2:1,h=Math.ceil(S*N/BW),t=new Float32Array(4*BW*h),P2=new Float32Array(3*N),n2=new Int16Array(2*S*N);let M=0;
  const put=(j,w,k)=>{const a=n[3*w],b=n[3*w+1],c=n[3*w+2],l=Math.abs(a)+Math.abs(b)+Math.abs(c)||1;let u=a/l,v=b/l;if(c<0){const f=u;u=(1-Math.abs(v))*(f>=0?1:-1);v=(1-Math.abs(f))*(v>=0?1:-1);}
    const i=S*j+k;for(let m=0;m<3;m++)t[4*i+m]=P[3*w+m];t[4*i+3]=Math.round((u+1)*2047)*4096+Math.round((v+1)*2047);n2[2*i]=Math.round(u*32767);n2[2*i+1]=Math.round(v*32767);};
  for(let i=0;i<E;i++){const w=iy[i];if(no[w]<0){const j=no[w]=M++,a=two?one[w]:w;for(let k=0;k<3;k++)P2[3*j+k]=P[3*a+k];put(j,a,0);if(two){put(j,other[w],1);n2[4*j]=n2[4*j]&~1|more[w];}}
    iy[i]=no[w];}
  const r=new T.BufferGeometry();r.setAttribute('position',new T.BufferAttribute(P2.subarray(0,3*M),3));r.setAttribute('normal',new T.BufferAttribute(n2.subarray(0,2*S*M),2*S,true));r.setIndex(new T.BufferAttribute(iy,1));
  const d=new T.DataTexture(t,BW,h,T.RGBAFormat,T.FloatType,undefined,undefined,undefined,T.NearestFilter,T.NearestFilter);d.generateMipmaps=false;d.unpackAlignment=4;d.needsUpdate=true;
  return{r,q:d,turn:vol>0?1:-1,n:S*M,two};
}
function sync(){   // the sets of the scene as they are now; false while there is none
  const G=o.layers(),b=o.box();if(!G||!b)return false;
  [[safe,G.safe,U.uBlue],[asym,G.asym,U.uRed]].forEach(([h,g,u])=>{
    const s=g.children[0]||null;if(h.src===s)return;
    if(h.sky){h.m.geometry.dispose();h.pos.dispose();drop([h.sky.sum,h.sky.two,h.sky.spare]);}
    h.src=s;h.id++;h.sky=h.pos=null;h.m.geometry=none;bright(flat);fresh=dirty=true;lit=have=false;job=0;lampLeft=NL;
    if(!s)return;
    const v=prepare(s.geometry);h.m.geometry=v.r;h.pos=v.q;h.turn=v.turn;h.two=v.two;h.sky=keep(BW,Math.ceil(v.n/BW));bright(h.sky);
    s.updateWorldMatrix(true,false);h.m.matrix.copy(s.matrixWorld);h.m.matrixWorld.copy(s.matrixWorld);U.uWorld.value.copy(s.matrixWorld);
    u.value.set(s.material.color.r,s.material.color.g,s.material.color.b);   // the colours of the page
    U.uC.value.copy(b.min).add(b.max).multiplyScalar(.5);U.uRad.value=.51*b.min.distanceTo(b.max);U.uZ0.value=b.min.z-.05*U.uRad.value;
  });
  return!!safe.src;
}

// ------------------------------ light ------------------------------
const KEY=new V3(.6097,-.2710,.7452).normalize(),kx=new V3(0,0,1).cross(KEY).normalize(),ky=KEY.clone().cross(kx),LAMPR=.046;
U.uL.value.forEach((d,i)=>{const r=Math.sqrt((i+.5)/NL)*LAMPR,a=2.39996*i;d.copy(KEY).addScaledVector(kx,r*Math.cos(a)).addScaledVector(ky,r*Math.sin(a)).normalize();});
const halton=(i,b)=>{let f=1,r=0;while(i>0){f/=b;r+=f*(i%b);i=Math.floor(i/b);}return r;};
const skyDir=(i,d)=>{const z=.02+.98*halton(i+1,2),s=Math.sqrt(1-z*z),p=2*Math.PI*halton(i+1,3);return d.set(s*Math.cos(p),s*Math.sin(p),z);};
// what a face with its normal at the height z gets from a sky that is brighter at the top: E0 + E1 z + E2 z²
{const E=[-1,0,1].map(z=>{const n=new V3(Math.sqrt(1-z*z),0,z),d=new V3(),s=new V3(),M=2000;for(let i=0;i<M;i++){skyDir(i,d);const c=n.dot(d);if(c>0)s.add(new V3(.62,.68,.78).lerp(new V3(.95,1,1.08),Math.pow(d.z,.6)).multiplyScalar(c*1.15*2*.98/M));}return s;});
  U.uE.value[0].copy(E[1]);U.uE.value[1].copy(E[2]).sub(E[0]).multiplyScalar(.5);U.uE.value[2].copy(E[2]).add(E[0]).multiplyScalar(.5).sub(E[1]);}
// the set h, with the material m, seen by the camera c. (Its matrix has a scale and a shift, and does not turn anything)
function pass(h,m,c){const a=h.m.matrixWorld,e=a.elements;U.uMVP.value.multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse).multiply(a);U.uPut.value.set(e[12],e[13],e[14],e[0]);h.s.overrideMaterial=m;R.render(h.s,c);}
function full(m,t){quad.material=m;R.setRenderTarget(t);R.render(qScene,qCam);}
function lookFrom(d,m){const r=U.uRad.value;oc.left=oc.bottom=-r;oc.right=oc.top=r;oc.near=0;oc.far=2*r;oc.up.set(Math.abs(d.z)>.95?1:0,0,Math.abs(d.z)>.95?0:1);oc.position.copy(U.uC.value).addScaledVector(d,r);oc.lookAt(U.uC.value);oc.updateMatrixWorld();oc.updateProjectionMatrix();m.multiplyMatrices(oc.projectionMatrix,oc.matrixWorldInverse);}
// what stops the light: the set that is seen as a solid. With a trajectory on the safe set is a veil, and only the asymptotic set does
function solid(){const v=o.vis,s=v.safe&&(!veiled()||!v.asym),h=s?safe:v.asym&&asym.src?asym:null;if(h)pass(h,mDepth[U.uNc.value?1:0],oc);}
const veiled=()=>{const G=o.layers(),v=o.vis;return v.traj&&G.traj.children.length>0||v.unctrl&&G.unctrl.children.length>0;};
const toMap=new M4();
function lampMap(i){const cx=i%ATL,cy=Math.floor(i/ATL),x=cx*TILE,y=cy*TILE;lookFrom(U.uL.value[i],U.uLm.value[i]);
  U.uLa.value[i].copy(toMap.set(.5/ATL,0,0,(cx+.5)/ATL,0,.5/ATL,0,(cy+.5)/ATL,0,0,.5,.5-.0014*1024/TILE,0,0,0,1)).multiply(U.uLm.value[i]);
  rtA.viewport.set(x,y,TILE,TILE);rtA.scissor.set(x,y,TILE,TILE);rtA.scissorTest=true;R.setRenderTarget(rtA);R.clear();solid();}
const kept=()=>[safe,asym].filter(h=>h.sky);
function skyStep(i){
  if(!i)kept().map(h=>h.sky).concat(flat).forEach(k=>{R.setRenderTarget(k.sum);R.clear();});
  lookFrom(skyDir(i,U.uDir.value),U.uDm.value);R.setRenderTarget(rtM);R.clear();solid();
  kept().forEach(h=>{U.uPos.value=h.pos;full(mSkyV,h.sky.sum);});
  full(mSkyF,flat.sum);
}
// The section of the sets by the plane of the cut k. When it is seen from very near, the texture covers only the part that is seen, and a little more,
// and is found again when that part is left behind. The first sum is found at once, with fewer points while the cut is being moved (quick), and the
// others when the scene is still, one for each picture
function section(k,version,quick,still){
  const c=cuts[k],q=U.uCut.value[k],n=[q.x,q.y,q.z],C=U.uC.value.toArray(),B=o.box(),lo=B.min.toArray(),hi=B.max.toArray(),a=Math.abs(n[2])>.5?[1,0,0]:[0,0,1],b=[n[1]*a[2]-n[2]*a[1],n[2]*a[0]-n[0]*a[2],n[0]*a[1]-n[1]*a[0]];
  const dot=(x,y)=>x[0]*y[0]+x[1]*y[1]+x[2]*y[2],half=x=>.505*(Math.abs((hi[0]-lo[0])*x[0])+Math.abs((hi[1]-lo[1])*x[1])+Math.abs((hi[2]-lo[2])*x[2])),A=half(a),D=half(b),w=q.w-dot(n,C),e=vp.elements;
  // the part of the plane that is seen: its limits along a and b, and the distance of its nearest point. m: 1 what fits in the screen, more with a margin
  const part=m=>{let l=[[-A,-D],[A,-D],[A,D],[-A,D]].map(([u,v])=>[u,v,...[0,1,3].map(i=>{const r=[e[i],e[i+4],e[i+8]];return dot(r,C)+e[i+12]+u*dot(r,a)+v*dot(r,b)+w*dot(r,n);})]);   // u, v and, on the screen, x, y and the distance
    for(const f of[p=>p[4]-.01,p=>m*p[4]+p[2],p=>m*p[4]-p[2],p=>m*p[4]+p[3],p=>m*p[4]-p[3]]){const g=[];l.forEach((p,i)=>{const s=l[(i+1)%l.length],x=f(p),y=f(s);if(x>=0)g.push(p);if((x>=0)!==(y>=0))g.push(p.map((v,j)=>v+(s[j]-v)*x/(x-y)));});l=g;if(!l.length)return null;}
    const u=l.map(p=>p[0]),v=l.map(p=>p[1]);return[Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v),Math.min(...l.map(p=>p[4]))];};
  const see=part(1),key=version+n+q.w,N=quick?SEC/2:SEC;if(!see)return;
  // px: size of a point of the screen there; size: that of a point of the texture
  const px=2*Math.tan(o.cam.fov*Math.PI/360)/H*see[4],size=r=>Math.max(r[2]-r[0],r[3]-r[1])/N,whole=[-A,-D,A,D],r=c.reg,fits=r[0]<=see[0]+1e-6&&r[1]<=see[1]+1e-6&&r[2]>=see[2]-1e-6&&r[3]>=see[3]-1e-6;
  const part_=()=>{const x=part(1.35).slice(0,4);return size(x)<.6*size(whole)?x:whole;};
  if(c.key!==key||!fits||c.n<N||size(r)>3*px&&size(part_())<.6*size(r)){c.key=key;c.n=N;c.m=0;c.reg=size(whole)>2.5*px?part_():whole;}
  else if(!still||c.m===8)return;
  if(!sum)sum=twoTarget(SEC,SEC,{type:T.HalfFloatType},'RG16F');if(!c.t)c.t=twoTarget(SEC,SEC,LIN);
  [sum,c.t].forEach(t=>{t.scissorTest=false;t.viewport.set(0,0,N,N);R.setRenderTarget(t);if(t===sum||!c.m)R.clear();});
  // seen along the normal from the plane itself, that leaves out what is before it, and shifted by less than a point of the texture
  const[u0,v0,u1,v1]=c.reg,X=2/(u1-u0),Y=2/(v1-v0),Z=-1/U.uRad.value,sx=c.m?(2*halton(c.m,2)-1)/N:0,sy=c.m?(2*halton(c.m,3)-1)/N:0;
  const M=new M4().set(a[0]*X,a[1]*X,a[2]*X,-(dot(a,C)+u0)*X-1+sx,b[0]*Y,b[1]*Y,b[2]*Y,-(dot(b,C)+v0)*Y-1+sy,n[0]*Z,n[1]*Z,n[2]*Z,-q.w*Z-1,0,0,0,1);
  R.setRenderTarget(sum);[safe,asym].forEach((h,i)=>{if(!h.src||!(i?o.vis.asym:o.vis.safe))return;U.uOut.value=h.turn;U.uMVP.value.multiplyMatrices(M,h.m.matrixWorld);h.s.overrideMaterial=mCount[i];R.render(h.s,qCam);});
  U.uAcc.value=sum.texture;full(mSection,c.t);c.m++;U['uSec'+k].value=c.t.texture;U.uFull.value[k]=8/c.m;U.uReg.value[k].set(u0,v0,N/SEC*X/2,N/SEC*Y/2);
}
let fade=1,fadeT=0;
function publish(now){   // the light that has been found comes in, from the one that is seen now
  kept().map(h=>h.sky).concat(flat).forEach(k=>{U.uSky.value=k.two.texture;U.uAcc.value=k.sum.texture;U.uF.value=fade;full(mPair,k.spare);const t=k.two;k.two=k.spare;k.spare=t;});
  fade=now?1:0;fadeT=performance.now();
}
// Some of the work that is left: n maps of depths. The lamp and the sky go side by side
let lampLeft=NL,lampAt=0,job=0,dirty=true,fresh=true,lit=false,turnOf=0;
function work(n){
  let lampNew=false;
  for(;n>0;n--){
    const skyLeft=job>0||dirty;if(!lampLeft&&!skyLeft)break;
    if(lampLeft&&(!skyLeft||(turnOf^=1))){lampMap(lampAt);lampAt=(lampAt+1)%NL;lampLeft--;lampNew=true;continue;}
    if(!job)dirty=false;
    skyStep(job++);
    // what the first directions give is shown already
    if(job>=SKY||job===QUICK||job>QUICK&&dirty){publish(fresh);if(job>=SKY)fresh=false;if(job>=SKY||dirty)job=0;}
  }
  if(lampNew)full(mFloor,rtF);
  if(!lampLeft&&!job&&!dirty)lit=true;
}

// ------------------------------ one picture ------------------------------
let have=false,now=0,shift=0;   // whether there is a picture to join the next one to, which of the two targets has it, and the last shift
const vp=new M4(),vpWas=new M4();
// the lines of sight: that of the place (x, y) of the screen, from 0 to 1, is O + x X + y Y. Its component along the axis of the camera is 1
function rays(p,m){const e=p.elements,a=m.elements,X=2/e[0],Y=2/e[5],x=(e[8]-1)/e[0],y=(e[9]-1)/e[5];
  U.uRayX.value.set(a[0],a[1],a[2]).multiplyScalar(X);U.uRayY.value.set(a[4],a[5],a[6]).multiplyScalar(Y);U.uRayO.value.set(a[0]*x+a[4]*y-a[8],a[1]*x+a[5]*y-a[9],a[2]*x+a[6]*y-a[10]);}
// s: points of the picture for each one of the screen, in each direction; mode, most, gate: see mBlend; moving: the cut is
function draw(s,mode,most,gate,moving){
  const cam=o.cam,v=o.vis,w=Math.max(2,Math.round(W*s)),h=Math.max(2,Math.round(H*s)),on=t=>{t.viewport.set(0,0,w,h);t.scissor.set(0,0,w,h);t.scissorTest=true;R.setRenderTarget(t);};
  shift=shift%SHIFTS+1;U.uJP.value.copy(U.uJ.value);U.uSizeP.value.copy(U.uSize.value);U.uJ.value.set(halton(shift,2)-.5,halton(shift,3)-.5);U.uSize.value.set(w,h);
  lc.copy(cam,false);const D=cam.position.distanceTo(U.uC.value),r=U.uRad.value,q=cam.view;lc.near=Math.max(.2,D-1.7*r);lc.far=D+2.6*r;
  lc.setViewOffset(q.fullWidth,q.fullHeight,q.offsetX+U.uJ.value.x*q.fullWidth/w,q.offsetY-U.uJ.value.y*q.fullHeight/h,q.width,q.height);lc.updateMatrixWorld();
  U.uCam.value.copy(cam.position);U.uPx.value=2*Math.tan(cam.fov*Math.PI/360)/h;U.uSeed.value=shift;{const a=.175*(shift&4?1:-1)/TILE;U.uTurn.value=shift&3;U.uSide.value.set(a,a,a,-a);}U.uNf.value.set(lc.far*lc.near/(lc.far-lc.near),lc.far/(lc.far-lc.near));
  const hasA=v.asym&&!!asym.src,tr=veiled(),hasT=tr||o.others().some(m=>m.visible),wall=k=>{U.uSky.value=k.sky.two.texture;pass(k,(U.uNc.value?mCut:mWhole)[k.two?1:0][k.turn>0?0:1],lc);};
  for(let k=0;k<U.uNc.value;k++)section(k,[safe.id,asym.id,v.safe,v.asym].join()+' ',mode===1&&moving,mode===2);
  U.uF.value=fade;U.uShowS.value=v.safe?1:0;U.uShowA.value=hasA?1:0;U.uTr.value=tr?1:0;U.uHasT.value=hasT?1:0;U.uPart.value=mode===2||tr?0:1;
  on(rtS);R.clear();if(v.safe)wall(safe);
  on(rtR);R.clear();if(hasA)wall(asym);
  if(hasT){on(rtT);R.clear();o.drawOthers(lc,w,h,mode===1);}
  now=1-now;rays(lc.projectionMatrix,lc.matrixWorld);
  U.uGS.value=rtS.texture;U.uDS.value=rtS.depthTexture;U.uGA.value=rtR.texture;U.uDA.value=rtR.depthTexture;U.uT.value=rtT.texture;U.uTd.value=rtT.depthTexture;U.uFlat.value=flat.two.texture;
  on(rtC[now]);quad.material=mShade[tr?1:0];R.render(qScene,qCam);
  rays(cam.projectionMatrix,lc.matrixWorld);U.uVPP.value.copy(vpWas);U.uMode.value=have?mode:0;U.uMax.value=most;U.uGate.value=gate;
  U.uCol.value=rtC[now].texture;U.uWas.value=rtC[1-now].texture;U.uHis.value=rtH[1-now].texture;full(mBlend,rtH[now]);
  have=true;vpWas.copy(vp);U.uCamP.value.copy(cam.position);
  U.uAcc.value=rtH[now].texture;full(mShow,null);
}

// ------------------------------ frames ------------------------------
let count=0,last=0,busy='',key='',K=o.mobile?1:2,KR=o.mobile?5:8;   // maps of depths per frame, while the picture is being moved or cut (K) and when nobody is touching it (KR)
// Where the pictures do not come at the pace of the screen, they have fewer points while the scene moves. It is hardly seen, since they are joined;
// it is decided after ten pictures or more, and points are given back only once, so that the sharpness does not come and go
const LEVEL=[1,.8,.66,.55,.45];let level=o.mobile?2:0,laps=0,lag=0,ups=0;
function pace(dt){
  laps++;lag+=(Math.min(dt,400)-lag)/Math.min(laps,12);
  if(laps>=10&&lag>25&&level<LEVEL.length-1){level=Math.min(LEVEL.length-1,level+(lag>80?2:1));laps=0;}
  else if(laps>=90&&lag<18&&level>0&&ups<1){level--;ups++;laps=0;}
}
// moved: the view or the scene has changed since the last frame; move: something is moving, or was a moment ago; hidden: the
// picture is not seen yet, and all the time can go to the light. Returns true when the picture is finished
function frame(moved,move,hidden){
  const t=performance.now(),dt=t-last;last=t;
  if(!sync())return false;
  // the work of each frame follows the speed of the machine
  if(busy==='view')pace(dt);else laps=0;
  if(busy==='rest'&&dt<250)KR=dt<60?Math.min(32,KR+2):dt>100?Math.max(2,KR>>1):KR;
  if(busy==='light'&&dt<250)K=dt<24?Math.min(16,K+1):dt>40?Math.max(1,K>>1):K;
  busy='';
  const ac=R.autoClear,col=R.getClearColor(new T.Color()),al=R.getClearAlpha();R.autoClear=false;R.setClearColor(0,0);R.shadowMap.needsUpdate=false;
  const end=v=>{R.autoClear=ac;R.setClearColor(col,al);return v;};
  if(size())have=false;
  let n=0,change=false;o.cutPlanes.forEach(p=>{if(p.constant>1e5)return;U.uCut.value[n++].set(-p.normal.x,-p.normal.y,-p.normal.z,p.constant);});U.uNc.value=n;U.uCorner.value=o.corner()&&n>1?1:0;
  // the light changes only with the cuts and with what is seen
  const v=o.vis,k=[v.safe,v.asym,veiled(),U.uCorner.value].concat(U.uCut.value.slice(0,n).map(c=>c.toArray())).join(),cutting=k!==key;if(cutting){key=k;lampLeft=NL;dirty=true;lit=false;change=true;}
  if(lampLeft||job||dirty){const touched=moved&&!hidden;busy=touched?'light':'rest';work(touched?K:KR);if(hidden)return end(false);change=true;}
  if(fade<1){fade=Math.min(1,Math.max(0,t-fadeT)/220);change=true;}
  o.cam.updateMatrixWorld();vp.multiplyMatrices(o.cam.projectionMatrix,o.cam.matrixWorldInverse);
  const turned=vp.elements.some((x,i)=>x!==vpWas.elements[i]);if(moved&&!turned)change=true;
  if(turned||change||!have){count=0;if(!busy&&turned)busy='view';draw(LEVEL[level],1,change?3:TURN,change?1:1.5,cutting);return end(false);}
  if(count<STILL){count++;draw(1,2,LONG,1);}
  return end(count>=STILL);
}
// whether the shaders could be prepared; asked when there is a picture
const fine=()=>!gl.isContextLost()&&!R.info.programs.some(p=>p.diagnostics&&p.diagnostics.runnable===false);
window.__D={sync,size,draw,section,pass,full,rays,U,R,o,gl,safe,asym,mWhole,mCut,mCount,mSection,mFloor,mSkyV,mSkyF,mPair,mDepth,mShade,mBlend,mShow,cuts,lc,vp,work,frame,get rt(){return{rtS,rtR,rtT,rtC,rtH,now,sum};}};
return{frame,fine,get lit(){return lit;},get state(){return{count,lampLeft,job,dirty,lit,fade,K,KR,level,lag,W,H};},set speed(k){K=KR=k;}};
};

window.__q=async(f,ext,gl)=>{const q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);f();gl.endQuery(ext.TIME_ELAPSED_EXT);gl.flush();let k=0;while(!gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)&&k++<600)await new Promise(r=>setTimeout(r,2));return gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6;};
window.__tm=async(list,reps=6,n=5)=>{const D=__D,R=D.R,gl=D.gl,ext=gl.getExtension('EXT_disjoint_timer_query_webgl2'),out={};R.autoClear=false;R.setClearColor(0,0);
 for(const[name,f]of Object.entries(list)){const v=[];for(let i=0;i<=n;i++){const t=await __q(()=>{for(let k=0;k<reps;k++)f(k);},ext,gl);if(i)v.push(t/reps);}v.sort((a,b)=>a-b);out[name]=+v[n>>1].toFixed(2);}
 R.autoClear=true;return out;};
window.__turn=a=>{const D=__D,cam=D.o.cam,C=D.U.uC.value,x=cam.position.x-C.x,y=cam.position.y-C.y,c=Math.cos(a),s=Math.sin(a);cam.position.set(C.x+c*x-s*y,C.y+s*x+c*y,cam.position.z);cam.rotateOnWorldAxis(cam.position.clone().set(0,0,1),a);cam.updateMatrixWorld();D.vp.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse);};
window.__situ=async(n=16)=>{const D=__D,R=D.R,gl=D.gl,ext=gl.getExtension('EXT_disjoint_timer_query_webgl2'),rr=R.render,rc=R.clear,recs=[];let cur;const T=(name,f)=>{const q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);f();gl.endQuery(ext.TIME_ELAPSED_EXT);cur.push([name,q]);};
 R.autoClear=false;R.setClearColor(0,0);const nm=s=>{if(s.overrideMaterial)return'wall';const m=s.children[0]&&s.children[0].material;return D.mShade.includes(m)?'shade':m===D.mBlend?'blend':m===D.mShow?'show':'others';};
 R.render=function(s,c){T(nm(s),()=>rr.call(R,s,c));};R.clear=function(){T('clear',()=>rc.apply(R,arguments));};
 for(let i=0;i<n;i++){cur=[];recs.push(cur);__turn(.01);D.draw(1,1,9,1.5);}
 R.render=rr;R.clear=rc;gl.flush();await new Promise(r=>setTimeout(r,900));R.autoClear=true;
 const m=recs[n-1].length,out=[];for(let j=0;j<m;j++){const v=recs.slice(4).filter(r=>r.length===m).map(r=>gl.getQueryParameter(r[j][1],gl.QUERY_RESULT)/1e6).sort((a,b)=>a-b);out.push(recs[n-1][j][0]+' '+v[v.length>>1].toFixed(2));}
 return out.filter(x=>!/^clear/.test(x)).join(', ')+' = '+out.reduce((a,b)=>a+ +b.split(' ')[1],0).toFixed(2);};
window.__burst=async(n=60)=>{const D=__D,gl=D.gl,R=D.R;R.autoClear=false;R.setClearColor(0,0);const sync=async()=>{const s=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();while(gl.clientWaitSync(s,0,0)===gl.TIMEOUT_EXPIRED)await new Promise(r=>setTimeout(r,0));};await sync();const t0=performance.now();let js=0;
 for(let i=0;i<n;i++){const a=performance.now();__turn(.01);D.draw(1,1,9,1.5);gl.flush();js+=performance.now()-a;if(i%6===5)await new Promise(r=>setTimeout(r,0));}
 await sync();const t=(performance.now()-t0)/n;R.autoClear=true;return t.toFixed(1)+' ms each ('+(js/n).toFixed(2)+' of script)';};
window.__cut=(ax,v)=>{document.querySelector('#t3-cutAx button[data-ax="'+ax+'"]').click();const e=document.getElementById('t3-cut');e.value=v;e.dispatchEvent(new Event('input'));};
window.__map=async(m,xu)=>{for(const[i,v]of[['t3-selMap',m],['t3-selXU',xu]]){const e=document.getElementById(i);if(v&&e.value!==v){e.value=v;e.dispatchEvent(new Event('change'));await new Promise(r=>setTimeout(r,300));}}let k=0;while(!document.getElementById('t3-loading').classList.contains('done')&&k++<300)await new Promise(r=>setTimeout(r,100));await new Promise(r=>setTimeout(r,2500));};
window.__comp=()=>{const D=__D,gl=D.gl,z=(Math.random()*1e6|0),one=m=>{const vs=gl.createShader(gl.VERTEX_SHADER),fs=gl.createShader(gl.FRAGMENT_SHADER);gl.shaderSource(vs,'#version 300 es\n'+m.vertexShader);gl.shaderSource(fs,'#version 300 es\n'+m.fragmentShader.replace(/void main\(\)\{/,'const float ZZ='+z+'.;void main(){if(gl_FragCoord.x>ZZ+1e6)discard;'));const t0=performance.now();gl.compileShader(vs);gl.compileShader(fs);const p=gl.createProgram();gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);const ok=gl.getProgramParameter(p,gl.LINK_STATUS);const t=performance.now()-t0;gl.deleteProgram(p);return(ok?'':'FAILED '+gl.getShaderInfoLog(fs)+gl.getProgramInfoLog(p)+' ')+t.toFixed(0);};
 const r={};for(const k of['mShade','mBlend','mShow','mWhole','mCut','mCount','mSection','mFloor','mSkyV','mSkyF','mPair','mDepth']){const m=[D[k]].flat(3);r[k]=m.map(one).join(' ');}return JSON.stringify(r);};
