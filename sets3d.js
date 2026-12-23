// How the safe sets of the 3D systems are drawn: walls with a soft shine, light faces where they are cut, soft shadows.
// index.html loads this file with the 3D view, and draws the sets in a plainer way if this one cannot run (no WebGL 2).
//
// The light does not depend on the point of view, so it is found once, when the sets are loaded or cut, and turning the
// scene changes nothing in it:
//  - The lamp is a disc: 16 points of it, always the same, each with a map of depths (all in the texture rtA).
//  - The sky: how much of it each point sees, from 64 directions, is kept in the vertices of the surfaces (sky()), and for
//    the floor and the faces of a corner cut, in a small texture (flat).
//  - The shadow on the floor is kept in a texture as well (rtF).
// When the sets are cut, the new light is found a little in each frame and comes in gradually.
//
// The picture. Each set is drawn once and only the normal, the light of the sky and the depth of its nearest wall are kept.
// A second drawing adds +1 or -1 for each wall behind the plane of the cut: where the sum is not zero, the point where the
// line of sight meets that plane is inside the set, and the flat face of the cut is seen there. At rest, pictures shifted by
// less than a pixel are averaged, which makes the edges smooth.
window.PCSets3D=function(o){
const T=o.THREE,R=o.R,V3=T.Vector3,NL=16,ATL=4,TILE=o.mobile?768:1024,MAP=1024,SKY=64,QUICK=24,SAMPLES=12,BW=2048,FL=512;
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
const VERT=`in vec3 position;in vec3 normal;uniform mat4 modelMatrix,viewMatrix,projectionMatrix;out vec3 vP;
void main(){vec4 p=modelMatrix*vec4(position,1.);vP=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`;
// the same with the normal, and the light of the sky kept for each vertex, which passes from uA to uB as uF goes from 0 to 1
const VERTN=`in vec3 position;in vec3 normal;uniform mat4 modelMatrix,viewMatrix,projectionMatrix;uniform sampler2D uA,uB;uniform float uF;out vec3 vP,vN;out float vO;
void main(){vec4 p=modelMatrix*vec4(position,1.);vP=p.xyz;vN=normal;ivec2 q=ivec2(gl_VertexID%${BW},gl_VertexID/${BW});vO=mix(texelFetch(uA,q,0).r,texelFetch(uB,q,0).r,uF);gl_Position=projectionMatrix*viewMatrix*p;}`;
const QUAD=`in vec3 position;in vec2 uv;out vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`;
const val=v=>({value:v}),list=f=>val(Array.from({length:NL},f));
const U={uCam:val(new V3()),uCut:val([0,1,2].map(()=>new T.Vector4())),uNc:val(0),uCorner:val(0),uOut:val(1),
  uA:val(null),uB:val(null),uF:val(1),uGS:val(null),uDS:val(null),uGA:val(null),uDA:val(null),uPar:val(null),uT:val(null),uTd:val(null),uAcc:val(null),uAtl:val(null),uMap:val(null),
  uFloor:val(null),uFA:val(null),uFB:val(null),uInv:val(new T.Matrix4()),uL:list(()=>new V3()),uLm:list(()=>new T.Matrix4()),uDir:val(new V3()),uPos:val(null),uWorld:val(new T.Matrix4()),uDm:val(new T.Matrix4()),
  uC:val(new V3()),uRad:val(40),uZ0:val(-30),uSeed:val(0),uPx:val(1),uSize:val(new T.Vector2(1,1)),uAll:val(new T.Vector2(1,1)),uTaps:val(8),uShowS:val(1),uShowA:val(1),uTr:val(0),uHasT:val(0),
  uK:val(1),uFx:val(0),uBlue:val(new V3()),uRed:val(new V3()),uE:val([0,1,2].map(()=>new V3()))};
const raw=(vs,fs,p)=>new T.RawShaderMaterial(Object.assign({glslVersion:T.GLSL3,vertexShader:vs,fragmentShader:COMMON+fs,uniforms:U,side:T.DoubleSide},p));
const FREE={depthTest:false,depthWrite:false},SUM=Object.assign({blending:T.CustomBlending,blendEquation:T.AddEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor,transparent:true},FREE);
// normal (two numbers, folded on an octahedron) and light of the sky. At an edge, the normal of the triangle and not the mean of both sides
const mWall=raw(VERTN,`in vec3 vP,vN;in float vO;out vec4 o;void main(){if(removed(vP))discard;vec3 n=normalize(vN),g=normalize(cross(dFdx(vP),dFdy(vP)));
  if(dot(g,uCam-vP)<0.)g=-g;float k=dot(n,g);if(k>.45)n=normalize(mix(g,n,smoothstep(.62,.88,k)));   // (less than that is a tiny fold of the surface, better not seen)
  n/=abs(n.x)+abs(n.y)+abs(n.z);vec2 e=n.z>=0.?n.xy:(1.-abs(n.yx))*vec2(n.x>=0.?1.:-1.,n.y>=0.?1.:-1.);o=vec4(e,vO,1.);}`);
const count=c=>raw(VERT,`in vec3 vP;uniform float uOut;out vec4 o;void main(){if(removed(vP))discard;int k;float t=capT(uCam,normalize(vP-uCam),k);if(uCorner==1&&distance(vP,uCam)<t)discard;
  float s=gl_FrontFacing==(uOut>0.)?-1.:1.;o=${c};}`,SUM);
const mCountS=count('vec4(s,0.,0.,0.)'),mCountA=count('vec4(0.,s,0.,0.)');
const mDepth=raw(VERT,`in vec3 vP;out vec4 o;void main(){if(removed(vP))discard;o=vec4(1.);}`,{colorWrite:false});

// ---- light of the sky: for each direction uDir, with the map of depths uMap, what each point gets (r) of what it would get with nothing in front (g) ----
const SEEN=`uniform sampler2DShadow uMap;uniform mat4 uDm;uniform vec3 uDir,uC;uniform float uRad,uZ0;
vec2 seen(vec3 p,vec3 n){float c=dot(n,uDir);if(c<=0.)return vec2(0);float u=uRad/40.;vec3 q=(uDm*vec4(p+n*.10*u,1.)).xyz*.5+.5;
  float k=q.x<=0.||q.y<=0.||q.x>=1.||q.y>=1.?1.:NEARER(uMap,vec3(q.xy,min(q.z-.0012,1.)));return vec2(k*c,c);}
`;
// uPos: the vertices, one in each point of the texture, with the normal packed in the fourth number (see prepare)
const mSkyV=raw(QUAD,SEEN+`uniform sampler2D uPos;uniform mat4 uWorld;out vec4 o;void main(){vec4 a=texelFetch(uPos,ivec2(gl_FragCoord.xy),0);vec2 e=vec2(floor(a.w/4096.),mod(a.w,4096.))/2047.-1.;
  vec3 n=vec3(e,1.-abs(e.x)-abs(e.y));if(n.z<0.)n.xy=(1.-abs(n.yx))*vec2(n.x>=0.?1.:-1.,n.y>=0.?1.:-1.);o=vec4(seen((uWorld*vec4(a.xyz,1.)).xyz,normalize(n)),0.,0.);}`,SUM);
// places of the small texture: a quarter for the floor and one for the face of each cut, over a square of side 2h
const PLACE=`vec3 place(vec2 uv,out vec3 n,out int k){ivec2 q=ivec2(uv*2.);k=q.x+2*q.y;vec2 s=fract(uv*2.)*2.-1.;
  if(k==0){n=vec3(0,0,1);return vec3(uC.xy+s*uRad*2.6,uZ0);}
  n=k<=uNc?uCut[k-1].xyz:vec3(0,0,1);vec3 a=abs(n.z)>.5?vec3(1,0,0):vec3(0,0,1),b=cross(n,a);float w=k<=uNc?uCut[k-1].w:0.;vec3 p=uC+(a*s.x+b*s.y)*uRad*1.05;return p+n*(w-dot(n,p));}
vec2 where_(int k,vec3 p){vec2 s;if(k==0)s=(p.xy-uC.xy)/(uRad*2.6);else{vec3 n=uCut[k-1].xyz,a=abs(n.z)>.5?vec3(1,0,0):vec3(0,0,1),b=cross(n,a);s=vec2(dot(p-uC,a),dot(p-uC,b))/(uRad*1.05);}
  return (vec2(float(k%2),float(k/2))+clamp(s*.5+.5,.004,.996))*.5;}
`;
const mSkyF=raw(QUAD,SEEN+PLACE+`in vec2 vUv;out vec4 o;void main(){vec3 n;int k;vec3 p=place(vUv,n,k);o=vec4(seen(p,n),0.,0.);}`,SUM);
const mShare=raw(QUAD,`uniform sampler2D uAcc;out vec4 o;void main(){vec2 a=texelFetch(uAcc,ivec2(gl_FragCoord.xy),0).rg;o=vec4(a.g>1e-4?a.r/a.g:0.);}`,FREE);
const mFade=raw(QUAD,`uniform sampler2D uA,uB;uniform float uF;out vec4 o;void main(){ivec2 q=ivec2(gl_FragCoord.xy);o=mix(texelFetch(uA,q,0),texelFetch(uB,q,0),uF);}`,FREE);

// ---- light of the lamp ----
const LAMP=`uniform sampler2DShadow uAtl;uniform mat4 uLm[16];uniform vec3 uL[16];
float reach(int i,vec3 p){vec3 q=(uLm[i]*vec4(p,1.)).xyz*.5+.5;if(q.x<=0.||q.y<=0.||q.x>=1.||q.y>=1.)return 1.;   // does the point i of the lamp reach p
  vec2 c=vec2(float(i%4),float(i/4)),e=(i%2==0?vec2(1.):vec2(1.,-1.))*.7/TILE;float z=min(q.z-.0014*TEX,1.);
  return .5*(NEARER(uAtl,vec3((c+clamp(q.xy+e,1./TILE,1.-1./TILE))/4.,z))+NEARER(uAtl,vec3((c+clamp(q.xy-e,1./TILE,1.-1./TILE))/4.,z)));}
`;
const DEF=`#define TILE ${TILE}.\n#define TEX ${(1024/TILE).toFixed(4)}\n`;
const mFloor=raw(QUAD,DEF+LAMP+`uniform vec3 uC;uniform float uRad,uZ0;in vec2 vUv;out vec4 o;void main(){vec3 p=vec3(uC.xy+(vUv*2.-1.)*uRad*2.6,uZ0);float s=0.;
  for(int i=0;i<16;i++)for(int k=0;k<4;k++){float r=sqrt((float(k)+.5)/4.)*uRad*.045,a=float(i)*1.7+2.39996*float(k);s+=reach(i,p+vec3(r*cos(a),r*sin(a),0.));}o=vec4(s/64.);}`,FREE);

const MAIN=`in vec2 vUv;out vec4 o;uniform sampler2D uGS,uDS,uGA,uDA,uPar,uT,uTd,uFloor,uFA,uFB;uniform mat4 uInv;uniform vec3 uC,uBlue,uRed,uE[3];uniform float uRad,uZ0,uSeed,uPx,uF;
uniform vec2 uSize,uAll;uniform int uShowS,uShowA,uTr,uHasT,uTaps;
#define TX(s) texelFetch(s,ivec2(gl_FragCoord.xy),0)
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
vec3 wpos(vec2 uv,float z){vec4 p=uInv*vec4(uv*2.-1.,z*2.-1.,1.);return p.xyz/p.w;}
vec3 unfold(vec2 e){vec3 n=vec3(e,1.-abs(e.x)-abs(e.y));if(n.z<0.)n.xy=(1.-abs(n.yx))*vec2(n.x>=0.?1.:-1.,n.y>=0.?1.:-1.);return normalize(n);}
float lamp(vec3 p,vec3 n){float s=0.;p+=n*.10*TEX*uRad/40.;for(int i=0;i<16;i++){float c=dot(n,uL[i]);if(c>0.)s+=c*reach(i,p);}return s/16.;}
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
float grain(vec3 p){return .5*vn(p*6.)+.3*vn(p*13.)+.2*vn(p*27.);}
// Lights and tones: those of the plain drawing of the page (MeshPhongMaterial of three.js, with its film curve)
const vec3 KEY=vec3(.867,.933,1.)*.95,FILL=vec3(.6,.667,.8)*.3,RIM=vec3(.6,.733,.933)*.3,SKYC=vec3(.667,.733,.867)*.35,LOW=vec3(.4,.467,.533)*.35;
const vec3 L=vec3(.6097,-.2710,.7452),F=vec3(-.5959,.6810,.4257),B=vec3(-.5657,-.4243,-.7071),BACK=vec3(.855,.880,.913);
const float SHINE=26.,SPEC=.12;
vec3 film(vec3 c){c*=1.1/.6;c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;
  c=(c*(c+.0245786)-.000090537)/(c*(.983729*c+.4329510)+.238081);return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);}
float gloss(vec3 n,vec3 v,vec3 l){vec3 h=normalize(v+l);float c=clamp(dot(n,l),0.,1.),b=clamp(dot(l,h),0.,1.);return c*mix(exp2((-5.55473*b-6.98316)*b),1.,SPEC)*.25*(SHINE*.5+1.)*pow(clamp(dot(n,h),0.,1.),SHINE);}
// shine: strength and colour of the highlights. The asymptotic set is nearly matt: on its narrow sheets, made of small triangles, white
// highlights jump from one to the next and look like faded paint
vec3 wall(vec3 col,vec3 shine,vec3 p,vec3 n,vec3 v,float open){float s=lamp(p,n),a=mix(.55,1.,open);
  vec3 D=KEY*s+a*(mix(LOW,SKYC,.5*n.z+.5)+FILL*max(dot(n,F),0.)+RIM*max(dot(n,B),0.));
  return film(col*D+shine*(KEY*gloss(n,v,L)*min(s/max(dot(n,L),.05),1.)+a*(FILL*gloss(n,v,F)+RIM*gloss(n,v,B))));}
vec3 clay(vec3 col,vec3 p,vec3 n,float s,float open){vec3 x=col*(.88+.2*grain((p-uC)*56./uRad))*(vec3(2.7,2.59,2.43)*s+(uE[0]+n.z*(uE[1]+n.z*uE[2]))*open+.38)*.42;   // light clay, for the faces of the cut
  return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
vec3 lin(vec3 s){return mix(s/12.92,pow((s+.055)/1.055,vec3(2.4)),step(.04045,s));}
`+PLACE+`
float kept(int k,vec3 p){vec2 q=where_(k,p);return mix(textureLod(uFA,q,0.).r,textureLod(uFB,q,0.).r,uF);}
// id: 0 the floor, 1 and 2 the wall of the safe set and of the asymptotic one, 3 and 4 the face of the cut k; g: normal and light of the sky of a wall
vec3 shade(int id,float t,vec4 g,int k,vec3 d){vec3 p=uCam+d*t,v=-d;
  if(id<0)return BACK;
  if(id==0){float r=length(p.xy-uC.xy)/uRad;if(r>2.5)return BACK;   // the floor is only seen by the shadow that falls on it
    return BACK*mix(vec3(1),mix(vec3(.50,.54,.60),vec3(1),textureLod(uFloor,(p.xy-uC.xy)/(uRad*5.2)+.5,0.).r)*mix(.72,1.,kept(0,p)),1.-smoothstep(1.3,2.5,r));}
  if(id<3){vec3 n=unfold(g.xy);float s=dot(n,v);if(s<0.)n=normalize(n-1.02*s*v);return id==1?wall(uBlue,vec3(1),p,n,v,g.z):wall(uRed,vec3(.16,.07,.05),p,n,v,g.z);}
  // the rim of the face of the cut is rounded: near it the normal leans outwards
  vec3 n=uCut[k].xyz,m=n;vec2 q=vec2(0);float w=0.,rp=clamp(.0065*uRad/(uPx*t),1.6,40.*uSize.y/900.),a0=uTaps<20?.4:6.2832*hash(gl_FragCoord.xy+uSeed*17.);bool only=uShowS==0;
  for(int j=0;j<20;j++){if(j>=uTaps)break;float r=sqrt((float(j)+.5)/float(uTaps)),a=a0+2.39996*float(j);vec2 e=r*vec2(cos(a),sin(a)),s=texelFetch(uPar,ivec2(clamp(gl_FragCoord.xy+e*rp,vec2(.5),uSize-.5)),0).rg;float u=(only?s.g:s.r)>.5?0.:1.;q+=u*e;w+=u;}
  w/=float(uTaps);if(w>0.){vec3 px=wpos(vUv+vec2(1./uSize.x,0.),.5)-uCam,py=wpos(vUv+vec2(0.,1./uSize.y),.5)-uCam;vec3 qx=uCam+px*dot(p-uCam,n)/dot(px,n)-p,qy=uCam+py*dot(p-uCam,n)/dot(py,n)-p;
    float xx=dot(qx,qx),xy=dot(qx,qy),yy=dot(qy,qy),D=xx*yy-xy*xy;vec2 h=vec2(yy*q.x-xy*q.y,xx*q.y-xy*q.x)/D;vec3 e=qx*h.x+qy*h.y;float l=length(e);if(l>0.)m=normalize(n+e/l*1.1*min(1.,w*2.2));}
  // nothing stands in front of the face of a plain cut; in a corner, the other faces do
  float s=max(dot(m,L),0.),open=1.;if(uCorner==1){s*=min(lamp(p,n)/max(dot(n,L),.05),1.);open=kept(k+1,p);}
  return clay(id==3?vec3(.40,.60,.88):vec3(.90,.27,.14),p,m,s,open);}
void main(){
  vec3 d=normalize(wpos(vUv,1.)-uCam),K=vec3(0),c;vec4 gb=TX(uGS),gr=TX(uGA);float zb=TX(uDS).r,zr=TX(uDA).r,tb=1e9,tr=1e9,tg=1e9,tt=1e9,ka=0.;int ib=1,ir=2,k;
  if(zb<1.)tb=distance(wpos(vUv,zb),uCam);if(zr<1.)tr=distance(wpos(vUv,zr),uCam);
  vec2 par=TX(uPar).rg;float tc=capT(uCam,d,k);bool iB=tc>0.&&par.r>.5&&uShowS==1&&tc<tb,iR=tc>0.&&par.g>.5&&uShowA==1&&tc<tr+.05;
  if(iR){tr=tc-1e-3;ir=4;}else if(iB&&tr>tc)tr=1e9;else tr-=.055;   // the red surface runs along the blue one and is taken a hair nearer
  if(iB){tb=tc;ib=3;}
  if(d.z<0.&&uCam.z>uZ0)tg=(uZ0-uCam.z)/d.z;
  if(uHasT==1){float z=TX(uTd).r;vec4 q=TX(uT);if(z<1.&&q.a>.01){tt=distance(wpos(vUv,z),uCam);K=lin(q.rgb/q.a);ka=q.a;}}   // trajectories and names
  float t=tg;int id=tg<1e8?0:-1;
  if(uTr==0){vec4 g=gb;if(tb<t){t=tb;id=ib;}if(tr<t){t=tr;id=ir;g=gr;}
    c=tt<t&&ka>.99?K:shade(id,t,g,k,d);if(tt<t)c=mix(c,K,ka);
  }else{   // with a trajectory on, the nearest wall of each set is a veil, thinner over the trajectory itself
    bool a=tt<t,rf=tr<tb;c=shade(id,t,gb,k,d);if(a)c=mix(c,K,ka);float q=a?mix(1.,.45,ka):1.;
    if(rf&&tb<min(tt,tg))c=mix(c,shade(ib,tb,gb,k,d),.30*q);
    if(tr<min(tt,tg))c=mix(c,shade(ir,tr,gr,k,d),.40*q);
    if(!rf&&tb<min(tt,tg))c=mix(c,shade(ib,tb,gb,k,d),.30*q);
  }
  o=vec4(c,1.);}
`;
const mShade=raw(QUAD,DEF+LAMP+MAIN,SUM);
// the picture on the screen. While it moves its edges are smoothed along their direction (uFx)
const mShow=raw(QUAD,`in vec2 vUv;out vec4 o;uniform sampler2D uAcc;uniform float uK;uniform vec2 uSize,uAll;uniform int uFx;
vec3 at(vec2 q){vec3 c=clamp(textureLod(uAcc,clamp(q,vec2(.5),uSize-.5)/uAll,0.).rgb*uK,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
void main(){vec2 q=vUv*uSize;vec3 c=at(q);const vec3 Y=vec3(.299,.587,.114);
  if(uFx==1){float a=dot(at(q+vec2(-1,-1)),Y),b=dot(at(q+vec2(1,-1)),Y),e=dot(at(q+vec2(-1,1)),Y),f=dot(at(q+vec2(1,1)),Y),m=dot(c,Y),lo=min(m,min(min(a,b),min(e,f))),hi=max(m,max(max(a,b),max(e,f)));
    if(hi-lo>.04){vec2 d=vec2(-((a+b)-(e+f)),(a+e)-(b+f));float r=max((a+b+e+f)*.03125,.0078125);d=clamp(d/(min(abs(d.x),abs(d.y))+r),-8.,8.);
      vec3 u=.5*(at(q+d*(1./3.-.5))+at(q+d*(2./3.-.5))),w=u*.5+.25*(at(q-d*.5)+at(q+d*.5));float l=dot(w,Y);c=l<lo||l>hi?u:w;}}
  float n=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);o=vec4(c+(n-.5)/255.,1.);}`,FREE);

// ------------------------------ targets ------------------------------
const NEAR={minFilter:T.NearestFilter,magFilter:T.NearestFilter,generateMipmaps:false,stencilBuffer:false},LIN={minFilter:T.LinearFilter,magFilter:T.LinearFilter},BYTE={type:T.UnsignedByteType,format:T.RedFormat};
function target(w,h,p,depth){const t=new T.WebGLRenderTarget(w,h,Object.assign({type:T.HalfFloatType,format:T.RGBAFormat,depthBuffer:!!depth},NEAR,p));if(depth)t.depthTexture=new T.DepthTexture(w,h,T.UnsignedIntType);return t;}
// a map of depths that is read as the answer, between 0 and 1, to whether a point is nearer than what it keeps
function mapTarget(w){const t=target(w,w,BYTE),d=t.depthTexture=new T.DepthTexture(w,w,T.UnsignedIntType,undefined,undefined,undefined,T.LinearFilter,T.LinearFilter);t.depthBuffer=true;R.setRenderTarget(t);
  R.state.bindTexture(gl.TEXTURE_2D,R.properties.get(d).__webglTexture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_FUNC,gl.LEQUAL);R.state.unbindTexture();R.setRenderTarget(null);return t;}
const drop=l=>l.forEach(t=>{if(t){if(t.depthTexture)t.depthTexture.dispose();t.dispose();}});
let W=0,H=0,rtS,rtR,rtP,rtT,rtC;
const rtA=mapTarget(TILE*ATL),rtM=mapTarget(MAP),rtF=target(FL/2,FL/2,Object.assign({},BYTE,LIN));
U.uAtl.value=rtA.depthTexture;U.uMap.value=rtM.depthTexture;U.uFloor.value=rtF.texture;
function size(){
  const w=R.domElement.width,h=R.domElement.height;if(w===W&&h===H)return false;
  drop([rtS,rtR,rtP,rtT,rtC]);W=w;H=h;rtS=target(w,h,{},true);rtR=target(w,h,{},true);rtP=target(w,h);
  rtT=target(w,h,{type:T.UnsignedByteType,encoding:T.sRGBEncoding},true);rtC=target(w,h,LIN);U.uAll.value.set(w,h);return true;
}
// what is kept of the light of the sky: sum: in the making; a, b: what is shown, from a to b; c: spare
const keep=(w,h,p)=>({w,h,sum:target(w,h),a:target(w,h,Object.assign({},BYTE,p)),b:target(w,h,Object.assign({},BYTE,p)),c:target(w,h,Object.assign({},BYTE,p))});
// until the light has been found, everything gets it whole
function bright(k){const c=R.getClearColor(new T.Color()),a=R.getClearAlpha();R.setClearColor(0xffffff,1);[k.a,k.b].forEach(t=>{R.setRenderTarget(t);R.clear();});R.setRenderTarget(null);R.setClearColor(c,a);}
const flat=keep(FL,FL,LIN);

// ------------------------------ sets ------------------------------
const none=new T.BufferGeometry(),qScene=new T.Scene(),quad=new T.Mesh(new T.PlaneGeometry(2,2),mShow),qCam=new T.Camera(),lc=new T.PerspectiveCamera(),oc=new T.OrthographicCamera(-1,1,1,-1,0,1);
quad.frustumCulled=false;qScene.add(quad);
const holder=()=>{const m=new T.Mesh(none,mWall),s=new T.Scene();m.frustumCulled=false;m.matrixAutoUpdate=false;s.add(m);s.autoUpdate=false;return{m,s,src:null,sky:null,pos:null,turn:1};};
const safe=holder(),asym=holder();
// The surface with one vertex for each point of space (the files repeat them), or one for each side where it has an edge, and
// smooth normals: the mean of those of the triangles around, averaged again with their neighbours, but not across an edge
function prepare(g){
  const p=g.attributes.position.array,x=g.index.array,nV=p.length/3,b=new Int32Array(p.buffer,p.byteOffset,p.length),id=new Int32Array(nV),ix=new Uint32Array(x.length);
  let z=1;while(z<2*nV)z<<=1;const tab=new Int32Array(z).fill(-1),first=new Int32Array(nV);let N=0;
  for(let i=0;i<nV;i++){const X=b[3*i],Y=b[3*i+1],Z=b[3*i+2];let h=(Math.imul(X,73856093)^Math.imul(Y,19349663)^Math.imul(Z,83492791));h=(h^(h>>>15))&(z-1);
    for(;;){const j=tab[h];if(j<0){tab[h]=N;first[N]=i;id[i]=N++;break;}const k=3*first[j];if(b[k]===X&&b[k+1]===Y&&b[k+2]===Z){id[i]=j;break;}h=(h+1)&(z-1);}}
  const F=x.length/3,fn=new Float32Array(3*F);let P=new Float32Array(3*N),n=new Float32Array(3*N),vol=0;
  for(let i=0;i<N;i++){const k=3*first[i];P[3*i]=p[k];P[3*i+1]=p[k+1];P[3*i+2]=p[k+2];}
  const unit=()=>{for(let i=0;i<n.length;i+=3){const l=Math.sqrt(n[i]*n[i]+n[i+1]*n[i+1]+n[i+2]*n[i+2])||1;n[i]/=l;n[i+1]/=l;n[i+2]/=l;}};
  const sum=()=>{for(let i=0;i<ix.length;i++){const a=3*ix[i],f=3*Math.floor(i/3);n[a]+=fn[f];n[a+1]+=fn[f+1];n[a+2]+=fn[f+2];}unit();};
  for(let i=0;i<x.length;i+=3){
    const a=3*(ix[i]=id[x[i]]),c=3*(ix[i+1]=id[x[i+1]]),d=3*(ix[i+2]=id[x[i+2]]),ux=P[c]-P[a],uy=P[c+1]-P[a+1],uz=P[c+2]-P[a+2],vx=P[d]-P[a],vy=P[d+1]-P[a+1],vz=P[d+2]-P[a+2];
    fn[i]=uy*vz-uz*vy;fn[i+1]=uz*vx-ux*vz;fn[i+2]=ux*vy-uy*vx;vol+=P[a]*fn[i]+P[a+1]*fn[i+1]+P[a+2]*fn[i+2];}
  sum();
  // edges: a triangle that does not look the way its vertex does takes a new vertex there, shared with those that look to the same side
  const extra=new Map(),from=[];
  for(let i=0;i<ix.length;i++){const a=3*ix[i],f=3*Math.floor(i/3),X=fn[f],Y=fn[f+1],Z=fn[f+2],l=Math.sqrt(X*X+Y*Y+Z*Z);
    if(!(l>0)||X*n[a]+Y*n[a+1]+Z*n[a+2]>.82*l)continue;
    const u=Math.abs(X),v=Math.abs(Y),w=Math.abs(Z),side=u>=v&&u>=w?(X>0?0:1):v>=w?(Y>0?2:3):Z>0?4:5,key=ix[i]*6+side;let e=extra.get(key);
    if(e===undefined){e=N+from.length;from.push(ix[i]);extra.set(key,e);}ix[i]=e;}
  if(from.length){const Q=new Float32Array(3*(N+from.length));Q.set(P);from.forEach((v,i)=>{for(let k=0;k<3;k++)Q[3*(N+i)+k]=P[3*v+k];});P=Q;N+=from.length;n=new Float32Array(3*N);sum();}
  for(let k=0;k<4;k++){const s=new Float32Array(n),o_=n,add=(i,j)=>{if(o_[i]*o_[j]+o_[i+1]*o_[j+1]+o_[i+2]*o_[j+2]>.8){s[i]+=o_[j];s[i+1]+=o_[j+1];s[i+2]+=o_[j+2];s[j]+=o_[i];s[j+1]+=o_[i+1];s[j+2]+=o_[i+2];}};
    for(let f=0;f<ix.length;f+=3){const a=3*ix[f],c=3*ix[f+1],d=3*ix[f+2];add(a,c);add(c,d);add(d,a);}n=s;unit();}
  if(vol<0)for(let i=0;i<n.length;i++)n[i]=-n[i];   // the normals turn outwards
  const r=new T.BufferGeometry();r.setAttribute('position',new T.BufferAttribute(P,3));r.setAttribute('normal',new T.BufferAttribute(n,3));r.setIndex(new T.BufferAttribute(ix,1));
  const h=Math.ceil(N/BW),t=new Float32Array(4*BW*h);
  for(let i=0;i<N;i++){const a=n[3*i],b=n[3*i+1],c=n[3*i+2],l=Math.abs(a)+Math.abs(b)+Math.abs(c)||1;let u=a/l,v=b/l;if(c<0){const w=u;u=(1-Math.abs(v))*(w>=0?1:-1);v=(1-Math.abs(w))*(v>=0?1:-1);}
    t[4*i]=P[3*i];t[4*i+1]=P[3*i+1];t[4*i+2]=P[3*i+2];t[4*i+3]=Math.round((u+1)*2047)*4096+Math.round((v+1)*2047);}
  const q=new T.DataTexture(t,BW,h,T.RGBAFormat,T.FloatType,undefined,undefined,undefined,T.NearestFilter,T.NearestFilter);q.generateMipmaps=false;q.unpackAlignment=4;q.needsUpdate=true;
  return{r,q,turn:vol>0?1:-1,n:N};
}
function sync(){   // the sets of the scene as they are now; false while there is none
  const G=o.layers(),b=o.box();if(!G||!b)return false;
  [[safe,G.safe,U.uBlue],[asym,G.asym,U.uRed]].forEach(([h,g,u])=>{
    const s=g.children[0]||null;if(h.src===s)return;
    if(h.sky){h.m.geometry.dispose();h.pos.dispose();drop([h.sky.sum,h.sky.a,h.sky.b,h.sky.c]);}
    h.src=s;h.sky=h.pos=null;h.m.geometry=none;bright(flat);fresh=dirty=true;lit=false;job=0;lampLeft=NL;acc=0;
    if(!s)return;
    const v=prepare(s.geometry);h.m.geometry=v.r;h.pos=v.q;h.turn=v.turn;h.sky=keep(BW,Math.ceil(v.n/BW));bright(h.sky);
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
function pass(sc,m,c){sc.overrideMaterial=m;R.render(sc,c);}
function full(m,t){quad.material=m;R.setRenderTarget(t);R.render(qScene,qCam);}
function lookFrom(d,m){const r=U.uRad.value;oc.left=oc.bottom=-r;oc.right=oc.top=r;oc.near=0;oc.far=2*r;oc.up.set(Math.abs(d.z)>.95?1:0,0,Math.abs(d.z)>.95?0:1);oc.position.copy(U.uC.value).addScaledVector(d,r);oc.lookAt(U.uC.value);oc.updateMatrixWorld();oc.updateProjectionMatrix();m.multiplyMatrices(oc.projectionMatrix,oc.matrixWorldInverse);}
// what stops the light: the set that is seen as a solid. With a trajectory on the safe set is a veil, and only the asymptotic set does
function solid(){const v=o.vis,s=v.safe&&(!veiled()||!v.asym);if(s)pass(safe.s,mDepth,oc);else if(v.asym&&asym.src)pass(asym.s,mDepth,oc);}
const veiled=()=>{const G=o.layers(),v=o.vis;return v.traj&&G.traj.children.length>0||v.unctrl&&G.unctrl.children.length>0;};
function lampMap(i){const x=(i%ATL)*TILE,y=Math.floor(i/ATL)*TILE;lookFrom(U.uL.value[i],U.uLm.value[i]);rtA.viewport.set(x,y,TILE,TILE);rtA.scissor.set(x,y,TILE,TILE);rtA.scissorTest=true;R.setRenderTarget(rtA);R.clear();solid();}
const kept=()=>[safe,asym].filter(h=>h.sky);
function skyStep(i){
  if(!i)kept().map(h=>h.sky).concat(flat).forEach(k=>{R.setRenderTarget(k.sum);R.clear();});
  lookFrom(skyDir(i,U.uDir.value),U.uDm.value);R.setRenderTarget(rtM);R.clear();solid();
  kept().forEach(h=>{U.uPos.value=h.pos;full(mSkyV,h.sky.sum);});
  full(mSkyF,flat.sum);
}
let fade=1,fadeT=0;
function publish(now){   // the light that has been found comes in, from the one that is seen now
  kept().map(h=>h.sky).concat(flat).forEach(k=>{
    U.uA.value=k.a.texture;U.uB.value=k.b.texture;U.uF.value=fade;full(mFade,k.c);const t=k.a;k.a=k.c;k.c=t;
    U.uAcc.value=k.sum.texture;full(mShare,k.b);});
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
// s: fraction of the points of the screen in each direction; jx, jy: shift, in pixels; add: added to the ones before it
function draw(s,seed,jx,jy,taps,add){
  const cam=o.cam,v=o.vis,w=Math.max(2,Math.round(W*s)),h=Math.max(2,Math.round(H*s)),on=t=>{t.viewport.set(0,0,w,h);t.scissor.set(0,0,w,h);t.scissorTest=true;R.setRenderTarget(t);};
  lc.copy(cam,false);const D=cam.position.distanceTo(U.uC.value),r=U.uRad.value;lc.near=Math.max(.2,D-1.7*r);lc.far=D+2.6*r;
  const q=cam.view;lc.setViewOffset(q.fullWidth,q.fullHeight,q.offsetX+jx*q.fullWidth/w,q.offsetY+jy*q.fullHeight/h,q.width,q.height);lc.updateMatrixWorld();
  U.uCam.value.copy(cam.position);U.uInv.value.multiplyMatrices(lc.projectionMatrix,lc.matrixWorldInverse).invert();U.uPx.value=2*Math.tan(cam.fov*Math.PI/360)/h;U.uSize.value.set(w,h);U.uSeed.value=seed;U.uTaps.value=taps;
  const hasA=v.asym&&!!asym.src,tr=veiled(),hasT=tr||o.others().some(m=>m.visible),wall=k=>{U.uA.value=k.sky.a.texture;U.uB.value=k.sky.b.texture;U.uF.value=fade;pass(k.s,mWall,lc);};
  U.uShowS.value=v.safe?1:0;U.uShowA.value=hasA?1:0;U.uTr.value=tr?1:0;U.uHasT.value=hasT?1:0;
  on(rtS);R.clear();if(v.safe)wall(safe);
  on(rtR);R.clear();if(hasA)wall(asym);
  on(rtP);R.clear();if(U.uNc.value){if(v.safe){U.uOut.value=safe.turn;pass(safe.s,mCountS,lc);}if(hasA){U.uOut.value=asym.turn;pass(asym.s,mCountA,lc);}}
  if(hasT){on(rtT);R.clear();o.drawOthers(lc,w,h);}
  U.uGS.value=rtS.texture;U.uDS.value=rtS.depthTexture;U.uGA.value=rtR.texture;U.uDA.value=rtR.depthTexture;U.uPar.value=rtP.texture;U.uT.value=rtT.texture;U.uTd.value=rtT.depthTexture;U.uFA.value=flat.a.texture;U.uFB.value=flat.b.texture;U.uF.value=fade;
  on(rtC);if(!add)R.clear();quad.material=mShade;R.render(qScene,qCam);
}
function show(k,fx){U.uAcc.value=rtC.texture;U.uK.value=1/k;U.uFx.value=fx?1:0;full(mShow,null);}

// ------------------------------ frames ------------------------------
let acc=0,last=0,busy='',key='',K=o.mobile?1:2,KR=o.mobile?5:8,mpx=o.mobile?.6e6:1.3e6;   // maps of depths per frame, while the picture is being moved or cut (K) and when nobody is touching it (KR); mpx: points of the picture while it moves
const MIN=o.mobile?.2e6:.4e6,MAX=o.mobile?1e6:2.4e6;
// moved: the view or the scene has changed since the last frame; move: something is moving, or was a moment ago; hidden: the
// picture is not seen yet, and all the time can go to the light. Returns true when the picture is finished
function frame(moved,move,hidden){
  const t=performance.now(),dt=t-last;last=t;
  if(!sync())return false;
  // the work of each frame follows the speed of the machine
  if(busy&&dt<250){
    if(busy==='rest')KR=dt<60?Math.min(32,KR+2):dt>100?Math.max(2,KR>>1):KR;
    else{if(busy==='light')K=dt<24?Math.min(16,K+1):dt>40?Math.max(1,K>>1):K;if(busy==='view'||K===1)mpx=dt>40?Math.max(MIN,mpx*.85):dt<20?Math.min(MAX,mpx*1.05):mpx;}}
  busy='';const touched=moved&&!hidden;
  const ac=R.autoClear,col=R.getClearColor(new T.Color()),al=R.getClearAlpha();R.autoClear=false;R.setClearColor(0,0);R.shadowMap.needsUpdate=false;
  const end=v=>{R.autoClear=ac;R.setClearColor(col,al);return v;};
  if(size())moved=true;
  let n=0;o.cutPlanes.forEach(p=>{if(p.constant>1e5)return;U.uCut.value[n++].set(-p.normal.x,-p.normal.y,-p.normal.z,p.constant);});U.uNc.value=n;U.uCorner.value=o.corner()&&n>1?1:0;
  // the light changes only with the cuts and with what is seen
  const v=o.vis,k=[v.safe,v.asym,veiled(),U.uCorner.value].concat(U.uCut.value.slice(0,n).map(c=>c.toArray())).join();if(k!==key){key=k;lampLeft=NL;dirty=true;lit=false;moved=true;}
  if(lampLeft||job||dirty){busy=touched?'light':'rest';work(touched?K:KR);acc=0;if(hidden)return end(false);moved=true;}
  if(fade<1){fade=Math.min(1,(t-fadeT)/220);moved=true;}
  if(moved||move){if(moved){if(!busy)busy='view';acc=0;draw(Math.min(1,Math.sqrt(mpx/(W*H))),0,0,0,8,false);}show(1,true);return end(false);}
  if(acc<SAMPLES){draw(1,acc,acc?halton(acc,2)-.5:0,acc?halton(acc,3)-.5:0,20,acc>0);acc++;}
  show(acc,acc<2);return end(acc>=SAMPLES);
}
// whether the shaders could be prepared; asked when there is a picture
const fine=()=>!gl.isContextLost()&&!R.info.programs.some(p=>p.diagnostics&&p.diagnostics.runnable===false);
return{frame,fine,get lit(){return lit;},get state(){return{acc,lampLeft,job,dirty,lit,fade,K,KR,mpx,W,H};},set speed(k){K=KR=k;}};
};
