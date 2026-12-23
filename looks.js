// TRIAL. Several looks of the 3D sets, to choose one: porcelain, matte clay, resin, metal, dark background and glass.
// index.html loads this file when one of them is chosen, for the systems of LOOK_MAPS.
//
// How a picture is made. Each set is drawn once and only the normal and the depth of its nearest wall are kept. A second
// drawing adds +1 or -1 for each wall behind the plane of the cut: where the sum is not zero, the point where the line of
// sight meets that plane is inside the set, and the flat face of the cut is seen there. The light comes from 16
// directions, 6 of them within a wide lamp and 10 over the sky, each with a map of depths of its own (all in one
// texture, rtA), which gives the soft shadows and the darkness of the narrow gaps. While something moves one picture is drawn per
// frame, with fewer points. At rest, pictures with other directions of the light and a shift of less than a pixel are
// averaged, and the shadows and the edges become smooth.
window.PCLooks=function(o){
const T=o.THREE,R=o.R,V3=T.Vector3,NL=16,ATL=4,TILE=o.mobile?768:1024,SAMPLES=16;
const gl=R.getContext();
if(!R.capabilities.isWebGL2||!(gl.getExtension('EXT_color_buffer_float')||gl.getExtension('EXT_color_buffer_half_float')))return null;

// ------------------------------ shaders ------------------------------
const COMMON=`precision highp float;precision highp int;precision highp sampler2D;
uniform vec3 uCam;uniform vec4 uCut[3];uniform int uNc,uCorner;   // uCut: normal, towards the side taken away, and offset
bool removed(vec3 p){if(uNc==0)return false;bool a=false,b=true;for(int k=0;k<uNc;k++){bool r=dot(uCut[k].xyz,p)>uCut[k].w;a=a||r;b=b&&r;}return uCorner==1?b:a;}
// distance at which the line c+t d leaves the part taken away, where it meets the face of the cut; -1 if it does not
float capT(vec3 c,vec3 d,out vec3 n){n=vec3(0);if(uNc==0)return -1.;float a=0.,b=1e9;int ka=-1,kb=-1;
  if(uCorner==1){for(int k=0;k<uNc;k++){float s=dot(uCut[k].xyz,d),h=uCut[k].w-dot(uCut[k].xyz,c),t=h/s;if(s>0.){if(t>a){a=t;ka=k;}}else{if(t<b){b=t;kb=k;}}}
    if(kb<0||a>=b||b<=0.)return -1.;n=uCut[kb].xyz;return b;}
  for(int k=0;k<uNc;k++){float s=dot(uCut[k].xyz,d),h=uCut[k].w-dot(uCut[k].xyz,c),t=h/s;if(s<0.){if(t>a){a=t;ka=k;}}else{if(t<b)b=t;}}
  if(ka<0||a>=b)return -1.;n=uCut[ka].xyz;return a;}
`;
const VS=`in vec3 position;in vec3 normal;uniform mat4 modelMatrix,viewMatrix,projectionMatrix;out vec3 vP,vN;
void main(){vec4 p=modelMatrix*vec4(position,1.);vP=p.xyz;vN=normal;gl_Position=projectionMatrix*viewMatrix*p;}`;
const VQ=`in vec3 position;in vec2 uv;out vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`;
const val=v=>({value:v}),list=f=>val(Array.from({length:NL},f));
const U={uCam:val(new V3()),uCut:val([0,1,2].map(()=>new T.Vector4())),uNc:val(0),uCorner:val(0),uOut:val(1),
  uB:val(null),uBd:val(null),uR:val(null),uRd:val(null),uPar:val(null),uG:val(null),uAtl:val(null),uT:val(null),uTd:val(null),uAcc:val(null),
  uInv:val(new T.Matrix4()),uL:list(()=>new V3()),uLc:list(()=>new V3()),uLm:list(()=>new T.Matrix4()),uC:val(new V3()),uRad:val(40),uZ0:val(-30),
  uSeed:val(0),uPx:val(1),uSize:val(new T.Vector2(1,1)),uAll:val(new T.Vector2(1,1)),uTaps:val(8),uShowS:val(1),uShowA:val(1),uTr:val(0),uHasT:val(0),uStale:val(0),uK:val(1),uExp:val(.4)};
const raw=(vs,fs,p)=>new T.RawShaderMaterial(Object.assign({glslVersion:T.GLSL3,vertexShader:vs,fragmentShader:COMMON+fs,uniforms:U,side:T.DoubleSide},p));
const SUM={depthTest:false,depthWrite:false,blending:T.CustomBlending,blendEquation:T.AddEquation,blendSrc:T.OneFactor,blendDst:T.OneFactor,transparent:true};
const mNormal=raw(VS,`in vec3 vP,vN;out vec4 o;void main(){if(removed(vP))discard;vec3 n=normalize(vN)*(gl_FrontFacing?1.:-1.),g=normalize(cross(dFdx(vP),dFdy(vP)));
  if(dot(g,uCam-vP)<0.)g=-g;if(dot(n,g)<0.)n=-n;o=vec4(normalize(mix(g,n,smoothstep(.62,.88,dot(n,g)))),1.);}`);   // at an edge, the normal of the triangle and not the mean of both sides
const count=c=>raw(VS,`in vec3 vP,vN;uniform float uOut;out vec4 o;void main(){if(removed(vP))discard;vec3 n;float t=capT(uCam,normalize(vP-uCam),n);if(uCorner==1&&distance(vP,uCam)<t)discard;
  float s=gl_FrontFacing==(uOut>0.)?-1.:1.;o=${c};}`,SUM);
const mCountS=count('vec4(s,0.,0.,0.)'),mCountA=count('vec4(0.,s,0.,0.)');
const mDepth=raw(VS,`in vec3 vP,vN;out vec4 o;void main(){if(removed(vP))discard;o=vec4(1.);}`,{colorWrite:false});
// glass: number of walls crossed before what is solid, and how much of them is seen edge on
const mWalls=raw(VS,`in vec3 vP,vN;out vec4 o;uniform sampler2D uRd,uTd;uniform int uTr,uHasT;void main(){ivec2 q=ivec2(gl_FragCoord.xy);if(removed(vP)||(uTr==0&&gl_FragCoord.z>texelFetch(uRd,q,0).r)||(uHasT==1&&gl_FragCoord.z>texelFetch(uTd,q,0).r))discard;
  float c=abs(dot(normalize(vN),normalize(vP-uCam)));o=vec4(pow(max(1.-c,0.),3.),1.,0.,0.);}`,SUM);
const mShow=raw(VQ,`in vec2 vUv;out vec4 o;uniform sampler2D uAcc;uniform float uK,uExp;uniform vec2 uSize,uAll;
void main(){vec3 x=textureLod(uAcc,min(vUv*uSize,uSize-.5)/uAll,0.).rgb*uK*uExp;vec3 c=clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);
  c=mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));float n=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);o=vec4(c+(n-.5)/255.,1.);}`,{depthTest:false,depthWrite:false});

const LIT=`in vec2 vUv;out vec4 o;uniform sampler2D uB,uBd,uR,uRd,uPar,uAtl,uG,uT,uTd;uniform mat4 uInv,uLm[16];uniform vec3 uL[16],uLc[16],uC;uniform float uRad,uZ0,uSeed,uPx,uExp;
uniform vec2 uSize,uAll;uniform int uShowS,uShowA,uTr,uHasT,uStale,uTaps;
#define TX(s) texelFetch(s,ivec2(gl_FragCoord.xy),0)
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
struct M{vec3 col,spec,sig;float rough,coat,sss,bev;};
vec3 wpos(vec2 uv,float z){vec4 p=uInv*vec4(uv*2.-1.,z*2.-1.,1.);return p.xyz/p.w;}
// does the light of direction i reach p (1 or 0); th: thickness crossed by it
float occ(int i,vec3 p,vec3 n,out float th){vec3 p1=p+n*.10*TEX;vec4 q=uLm[i]*vec4(p1,1.);vec2 s=q.xy*.5+.5;float z=q.z*.5+.5;th=0.;if(s.x<=0.||s.y<=0.||s.x>=1.||s.y>=1.)return 1.;
  vec2 j=vec2(hash(gl_FragCoord.xy+float(i)*7.1+uSeed*13.7),hash(gl_FragCoord.yx+float(i)*3.3+uSeed*5.1))-.5;s+=j*1.6/TILE;s=clamp(s,.6/TILE,1.-.6/TILE);
  float d=textureLod(uAtl,(vec2(float(i%4),float(i/4))+s)/4.,0.).r;if(d>=.99999)return 1.;th=max(0.,(z-d)*2.*uRad);
  if(uStale==1&&removed(p1+uL[i]*th)){th=0.;return 1.;}   // this map was drawn with an earlier cut
  return z-d>.0012*TEX?0.:1.;}
float ggx(float nh,float a){float a2=a*a,d=nh*nh*(a2-1.)+1.;return a2/(3.14159*d*d);}
vec3 env(vec3 r,float rough);
vec3 lit(vec3 p,vec3 n,vec3 v,M m,out float ao){vec3 D=vec3(0),S=vec3(0),X=vec3(0);float a=max(.04,m.rough*m.rough),nv=clamp(dot(n,v),.02,1.),A=0.,B=0.;
  for(int i=0;i<16;i++){float th,k=occ(i,p,n,th),c=dot(n,uL[i]);A+=k*max(c,0.);B+=max(c,0.);
    if(m.sss>0.){X+=uLc[i]*exp(-(th+.15)*m.sig)*(.35+.65*max(0.,-c)+.25);}
    if(c>0.&&k>0.){D+=uLc[i]*c;vec3 h=normalize(v+uL[i]);float nh=clamp(dot(n,h),0.,1.),vh=clamp(dot(v,h),0.,1.),k2=a*.5,g=1./((nv*(1.-k2)+k2)*(c*(1.-k2)+k2)*4.);S+=uLc[i]*c*min(ggx(nh,a)*g,30.)*(m.spec+(1.-m.spec)*pow(1.-vh,5.));}}
  ao=A/max(B,1e-3);vec3 r=reflect(-v,n);float fr=pow(1.-nv,5.);
  vec3 c=m.col*(D*(1.-m.sss*.6)+AMB)+S+m.col*X*m.sss;   // AMB: light that has bounced between the walls
  if(m.coat>0.)c+=m.coat*(.04+.96*fr)*env(r,.08)*mix(.15,1.,ao*ao);
  return c;}
// the light that is shown as the colour s of the screen: for the trajectories and the names, whose colours are fixed
vec3 inv(vec3 s){vec3 y=min(mix(s/12.92,pow((s+.055)/1.055,vec3(2.4)),step(.04045,s)),.985),a=2.43*y-2.51,b=.59*y-.03;return (-b-sqrt(max(b*b-4.*a*.14*y,0.)))/(2.*a)/uExp;}
`;
const MAIN=`
vec3 shade(int id,float t,vec3 n,vec3 d){vec3 p=uCam+d*t,v=-d;float ao=1.;
  if(id<0)return back(d);
  if(id==0){M g=M(gcol(),vec3(.03),vec3(1),.7,0.,0.,0.);vec3 c=lit(p,vec3(0,0,1),v,g,ao);return mix(c,back(d),smoothstep(1.2,2.6,length(p.xy-uC.xy)/uRad));}
  n=normalize(n);M m=mat(id,p);if(dot(n,v)<0.)n=normalize(n-1.02*dot(n,v)*v);
  if(id>=3&&m.bev>0.){   // the rim of the face of the cut is rounded: near it the normal leans outwards
    vec2 g=vec2(0);float w=0.,rp=clamp(m.bev/(uPx*t),1.6,40.*uSize.y/900.),a0=uTaps<20?.4:6.2832*hash(gl_FragCoord.xy+uSeed*17.);bool only=uShowS==0;
    for(int k=0;k<20;k++){if(k>=uTaps)break;float r=sqrt((float(k)+.5)/float(uTaps)),a=a0+2.39996*float(k);vec2 e=r*vec2(cos(a),sin(a)),q=texelFetch(uPar,ivec2(clamp(gl_FragCoord.xy+e*rp,vec2(.5),uSize-.5)),0).rg;float u=(only?q.g:q.r)>.5?0.:1.;g+=u*e;w+=u;}
    w/=float(uTaps);if(w>0.){vec3 px=wpos(vUv+vec2(1./uSize.x,0.),.5)-uCam,py=wpos(vUv+vec2(0.,1./uSize.y),.5)-uCam;vec3 qx=uCam+px*dot(p-uCam,n)/dot(px,n)-p,qy=uCam+py*dot(p-uCam,n)/dot(py,n)-p;
      float xx=dot(qx,qx),xy=dot(qx,qy),yy=dot(qy,qy),D=xx*yy-xy*xy;vec2 h=vec2(yy*g.x-xy*g.y,xx*g.y-xy*g.x)/D;vec3 e=qx*h.x+qy*h.y;float l=length(e);if(l>0.)n=normalize(n+e/l*1.1*min(1.,w*2.2));}}
  vec3 c=lit(p,n,v,m,ao);return finish(id,p,n,v,ao,c);}
void main(){
  vec3 d=normalize(wpos(vUv,1.)-uCam),v=-d,cn,nb=TX(uB).xyz,nr=TX(uR).xyz;float zb=TX(uBd).r,zr=TX(uRd).r,tb=1e9,tr=1e9,tg=1e9,tt=1e9;int ib=1,ir=2;
  if(zb<1.)tb=distance(wpos(vUv,zb),uCam);if(zr<1.)tr=distance(wpos(vUv,zr),uCam);
  vec2 par=TX(uPar).rg;float tc=capT(uCam,d,cn);bool iB=tc>0.&&par.r>.5&&uShowS==1&&tc<tb,iR=tc>0.&&par.g>.5&&uShowA==1&&tc<tr+.05;
  if(iR){tr=tc-1e-3;ir=4;nr=cn;}else if(iB&&tr>tc)tr=1e9;else tr-=RPULL;   // the red surface runs along the blue one and is taken a hair nearer
  if(iB){tb=tc;ib=3;nb=cn;}
  if(d.z<0.&&uCam.z>uZ0)tg=(uZ0-uCam.z)/d.z;
  vec3 K=vec3(0);if(uHasT==1){float z=TX(uTd).r;if(z<1.){tt=distance(wpos(vUv,z),uCam);K=inv(TX(uT).rgb);}}
  float t=tg;int id=tg<1e8?0:-1;vec3 n=vec3(0,0,1),c;
#ifndef GLASS
  if(uTr==0){
    if(tb<t){t=tb;id=ib;n=nb;}if(tr<t){t=tr;id=ir;n=nr;}
    c=tt<t?K:shade(id,t,n,d);
  }else{   // with a trajectory on, the nearest wall of each set is a veil, thinner over the trajectory itself
    c=tt<t?K:shade(id,t,n,d);bool rf=tr<tb;float q=tt<t?.45:1.;
    if(rf&&tb<min(tt,tg))c=mix(c,shade(ib,tb,nb,d),.30*q);
    if(tr<min(tt,tg))c=mix(c,shade(ir,tr,nr,d),.40*q);
    if(!rf&&tb<min(tt,tg))c=mix(c,shade(ib,tb,nb,d),.30*q);
  }
#else
  if(uTr==0&&tr<t){t=tr;id=ir;n=nr;}
  c=tt<t?K:shade(id,t,n,d);
  if(uTr==1&&tr<min(tt,tg))c=mix(c,shade(ir,tr,nr,d),tt<tg?.2:.45);
  {vec4 G=TX(uG);c*=exp(-vec3(.090,.034,.010)*min(G.g,14.));c+=vec3(.30,.56,1.)*(1.-exp(-G.r*.20))*1.5;
   if(tb<1e8&&!iB&&tb<tt){vec3 m=normalize(nb);if(dot(m,v)<0.)m=-m;float f=.04+.96*pow(1.-clamp(dot(m,v),0.,1.),5.);c=mix(c,env(reflect(-v,m),.1),min(f*1.3,1.));}
   if(iB&&!iR&&tc<tt)c=mix(c,vec3(.55,.75,1.)*1.8,.22);}
#endif
  o=vec4(c,1.);}
`;
// lamps of a studio, seen in the glossy surfaces
const STUDIO=`float bx(vec3 r,vec3 c,vec3 a,vec3 b,vec2 s,float f){float z=dot(r,c);if(z<=0.)return 0.;vec2 q=vec2(dot(r,a),dot(r,b))/z;vec2 w=smoothstep(s+f,s-f,abs(q));return w.x*w.y;}
vec3 env(vec3 r,float rough){vec3 c=mix(vec3(.45,.48,.52),vec3(.16,.19,.25),smoothstep(-.1,.6,r.z));if(r.z<0.)c=mix(c,vec3(.55),min(1.,-r.z*2.));
  vec3 k=normalize(vec3(.55,-.25,.75));vec3 a=normalize(cross(vec3(0,0,1),k)),b=cross(k,a);c+=vec3(5.5,5.3,5.)*bx(r,k,a,b,vec2(.40,.27),.26);
  k=normalize(vec3(-.2,.95,.4));a=normalize(cross(vec3(0,0,1),k));b=cross(k,a);c+=vec3(2.2,2.4,2.7)*bx(r,k,a,b,vec2(.22,.7),.24);
  k=normalize(vec3(.75,-.9,.25));a=normalize(cross(vec3(0,0,1),k));b=cross(k,a);c+=vec3(1.8,1.8,1.9)*bx(r,k,a,b,vec2(.1,.8),.20);return c;}
`;
const NOISE=`float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
float grain(vec3 p){return .5*vn(p*6.)+.3*vn(p*13.)+.2*vn(p*27.);}
`;
const LIGHTBG=k=>`vec3 back(vec3 d){return mix(vec3(.62,.66,.71),vec3(1.05,1.10,1.16),smoothstep(-.75,.15,d.z))*${k.toFixed(2)};}vec3 gcol(){return vec3(.60,.62,.64);}
`;
const DARKBG=`vec3 back(vec3 d){return mix(vec3(.018,.021,.028),vec3(.05,.058,.075),smoothstep(-.7,.2,d.z));}vec3 gcol(){return vec3(.055,.06,.07);}
`;
const PLAIN=`vec3 finish(int id,vec3 p,vec3 n,vec3 v,float ao,vec3 c){return c;}
`;
// ------------------------------ looks ------------------------------
// mat(id,p): colour and finish of the outer wall (1: safe set, 2: asymptotic) and of the face of the cut (3 and 4)
const L0={key:[.45,-.45,.72],keySize:.28,keyCol:[1,.96,.9],keyI:2.7,skyI:.95,skyLow:.02,zen:[.95,1,1.08],hor:[.62,.68,.78],exp:.40};
const LOOK={
porcelain:[{},NOISE+LIGHTBG(1.9)+PLAIN+`M mat(int id,vec3 p){float g=grain(p);if(id==1)return M(vec3(.022,.085,.36),vec3(.04),vec3(1),.5,1.,0.,0.);if(id==2)return M(vec3(.56,.04,.018),vec3(.04),vec3(1),.5,.8,0.,0.);
  if(id==3)return M(vec3(.86,.82,.74)*(.86+.22*g),vec3(.03),vec3(1),.85,0.,0.,.20);return M(vec3(.74,.125,.045)*(.84+.26*g),vec3(.03),vec3(1),.85,0.,0.,.20);}`],
clay:[{keySize:.36,skyI:1.15,exp:.42},NOISE+LIGHTBG(1.8)+PLAIN+`M mat(int id,vec3 p){float g=.88+.2*grain(p*1.4);if(id==1)return M(vec3(.10,.235,.52)*g,vec3(.02),vec3(1),1.,0.,0.,0.);if(id==2)return M(vec3(.62,.085,.04)*g,vec3(.02),vec3(1),1.,0.,0.,0.);
  if(id==3)return M(vec3(.40,.60,.88)*g,vec3(.02),vec3(1),1.,0.,0.,.26);return M(vec3(.90,.27,.14)*g,vec3(.02),vec3(1),1.,0.,0.,.26);}`],
resin:[{keyI:3.4,skyI:.8,key:[-.25,-.75,.6],exp:.46},LIGHTBG(1.7)+PLAIN+`M mat(int id,vec3 p){if(id==1)return M(vec3(.02,.16,.60),vec3(.04),vec3(1.1,.42,.10),.35,1.,1.1,0.);if(id==2)return M(vec3(.85,.07,.015),vec3(.04),vec3(.10,.75,1.2),.35,1.,.9,0.);
  if(id==3)return M(vec3(.04,.24,.74),vec3(.04),vec3(1.0,.34,.08),.3,.7,1.2,.26);return M(vec3(.95,.12,.02),vec3(.04),vec3(.10,.7,1.2),.3,.7,1.,.26);}`],
metal:[{keyI:3.0,exp:.52},NOISE+LIGHTBG(1.4)+`vec3 finish(int id,vec3 p,vec3 n,vec3 v,float ao,vec3 c){if(id>=3){vec3 a=abs(n.x)>.7?vec3(1,0,0):abs(n.y)>.7?vec3(0,1,0):vec3(0,0,1),q=p-uC;q-=a*dot(q,a);float r=length(q);vec3 t=normalize(cross(a,q));
  float s=0.;for(int i=0;i<16;i++){vec3 h=normalize(v+uL[i]);float k=dot(h,t);float th,o_=occ(i,p,n,th);s+=o_*dot(uLc[i],vec3(.33))*pow(max(0.,1.-k*k),70.);}
  float l=vn(vec3(r*16.,1.3,.7))*.6+vn(vec3(r*45.,2.3,.2))*.4;c=(id==3?vec3(.62,.64,.67):vec3(.86,.36,.19))*(.52*ao+s*.62)*(.72+.5*l);}return c;}
M mat(int id,vec3 p){if(id==1)return M(vec3(.006,.03,.12),vec3(.06,.22,.74),vec3(1),.42,.5,0.,0.);if(id==2)return M(vec3(.06,.008,.002),vec3(.90,.24,.09),vec3(1),.42,.4,0.,0.);
  return M(vec3(.4),vec3(.5),vec3(1),.5,.0,0.,.2);}`],
dark:[{dark:true,amb:.22,keyI:4.2,skyI:.42,key:[.25,-.75,.62],keySize:.2,zen:[.45,.65,1.2],hor:[.2,.28,.5],keyCol:[1,.92,.82],exp:.44},NOISE+DARKBG+PLAIN+`M mat(int id,vec3 p){float g=grain(p);if(id==1)return M(vec3(.02,.10,.44),vec3(.04),vec3(1),.45,.7,0.,0.);if(id==2)return M(vec3(.78,.075,.02),vec3(.04),vec3(1),.45,.6,0.,0.);
  if(id==3)return M(vec3(.80,.80,.78)*(.86+.22*g),vec3(.03),vec3(1),.85,0.,0.,.2);return M(vec3(.95,.20,.06)*(.84+.26*g),vec3(.03),vec3(1),.85,0.,0.,.2);}`],
glass:[{glass:true,skyI:1.1},LIGHTBG(1.9)+PLAIN+`M mat(int id,vec3 p){if(id==2)return M(vec3(.78,.06,.02),vec3(.04),vec3(1),.4,.8,0.,0.);return M(vec3(.95,.20,.08),vec3(.04),vec3(1),.5,.3,0.,.2);}`]};
let name='',st=null,mShade=null;
const made={};
function set(n){
  if(!n){name='';st=null;free();return;}
  name=n;st=Object.assign({},L0,LOOK[n][0]);U.uExp.value=st.exp;
  mShade=made[n]||(made[n]=raw(VQ,(st.glass?'#define GLASS\n':'')+'#define RPULL .055\n#define TILE '+TILE+'.\n#define TEX '+(1024/TILE).toFixed(4)+'\n#define AMB '+(st.amb||.38).toFixed(3)+'\n'+LIT+STUDIO+LOOK[n][1]+MAIN,SUM));
  fresh=true;
}

// ------------------------------ targets, sets and light ------------------------------
let W=0,H=0,rtB,rtR,rtP,rtG,rtT,rtC,rtA=null;
const NEAR={minFilter:T.NearestFilter,magFilter:T.NearestFilter,generateMipmaps:false,stencilBuffer:false};
function target(w,h,p,depth){const t=new T.WebGLRenderTarget(w,h,Object.assign({type:T.HalfFloatType,format:T.RGBAFormat,depthBuffer:!!depth},NEAR,p));if(depth)t.depthTexture=new T.DepthTexture(w,h,T.UnsignedIntType);return t;}
function free(){[rtB,rtR,rtP,rtG,rtT,rtC,rtA].forEach(t=>{if(t){if(t.depthTexture)t.depthTexture.dispose();t.dispose();}});rtB=rtR=rtP=rtG=rtT=rtC=rtA=null;W=H=0;sS.geometry=sA.geometry=none;}
function size(){
  const w=R.domElement.width,h=R.domElement.height;
  if(!rtA)rtA=target(TILE*ATL,TILE*ATL,{type:T.UnsignedByteType,format:T.RedFormat},true);
  if(w===W&&h===H)return false;
  [rtB,rtR,rtP,rtG,rtT,rtC].forEach(t=>{if(t){if(t.depthTexture)t.depthTexture.dispose();t.dispose();}});
  W=w;H=h;rtB=target(w,h,{},true);rtR=target(w,h,{},true);rtP=target(w,h);rtG=target(w,h);
  rtT=target(w,h,{type:T.UnsignedByteType,encoding:T.sRGBEncoding},true);rtC=target(w,h,{minFilter:T.LinearFilter,magFilter:T.LinearFilter});
  U.uAll.value.set(w,h);return true;
}
const none=new T.BufferGeometry(),holder=()=>{const m=new T.Mesh(none,mNormal),s=new T.Scene();m.frustumCulled=false;m.matrixAutoUpdate=false;s.add(m);s.autoUpdate=false;return[m,s];};
const[sS,scS]=holder(),[sA,scA]=holder(),qScene=new T.Scene(),quad=new T.Mesh(new T.PlaneGeometry(2,2),mShow),qCam=new T.Camera(),lc=new T.PerspectiveCamera();
quad.frustumCulled=false;qScene.add(quad);
// 1 if the triangles of a closed surface turn outwards, -1 if they turn inwards
function turn(g){if(g.userData.turn)return g.userData.turn;const p=g.attributes.position.array,x=g.index.array;let v=0;
  for(let i=0;i<x.length;i+=3){const a=3*x[i],b=3*x[i+1],c=3*x[i+2];v+=p[a]*(p[b+1]*p[c+2]-p[b+2]*p[c+1])-p[a+1]*(p[b]*p[c+2]-p[b+2]*p[c])+p[a+2]*(p[b]*p[c+1]-p[b+1]*p[c]);}
  return g.userData.turn=v>0?1:-1;}
// The same surface with smoother normals, so that the highlights do not show the triangles: the vertices at one point share
// theirs, and each normal is averaged five times with those around it, but not across an edge
function smooth(g){
  if(g.userData.smooth)return g.userData.smooth;
  const p=g.attributes.position.array,x=g.index.array,nV=p.length/3,b=new Int32Array(p.buffer,p.byteOffset,p.length),pt=new Int32Array(nV),n=new Float32Array(g.attributes.normal.array);
  let z=1;while(z<2*nV)z<<=1;const tab=new Int32Array(z).fill(-1);
  for(let i=0;i<nV;i++){const X=b[3*i],Y=b[3*i+1],Z=b[3*i+2];let h=(Math.imul(X,73856093)^Math.imul(Y,19349663)^Math.imul(Z,83492791));h=(h^(h>>>15))&(z-1);
    for(;;){const j=tab[h];if(j<0){tab[h]=i;pt[i]=i;break;}if(b[3*j]===X&&b[3*j+1]===Y&&b[3*j+2]===Z){pt[i]=j;break;}h=(h+1)&(z-1);}}
  const near=(a,i,j)=>{const c=a[3*i]*a[3*j]+a[3*i+1]*a[3*j+1]+a[3*i+2]*a[3*j+2];return c>0&&c*c>.64*(a[3*i]**2+a[3*i+1]**2+a[3*i+2]**2)*(a[3*j]**2+a[3*j+1]**2+a[3*j+2]**2);};
  for(let k=0;k<6;k++){
    let s=n;
    if(k){s=new Float32Array(n.length);
      const add=(i,j)=>{if(near(n,i,j)){s[3*i]+=n[3*j];s[3*i+1]+=n[3*j+1];s[3*i+2]+=n[3*j+2];}};
      for(let f=0;f<x.length;f+=3){const A=x[f],B=x[f+1],C=x[f+2];add(A,A);add(A,B);add(A,C);add(B,A);add(B,B);add(B,C);add(C,A);add(C,B);add(C,C);}}
    // the copies of one point that look nearly the same way as the first one are added up
    const q=new Float32Array(n.length),to=new Int32Array(nV);
    for(let i=0;i<nV;i++){const j=to[i]=near(s,i,pt[i])?pt[i]:i;q[3*j]+=s[3*i];q[3*j+1]+=s[3*i+1];q[3*j+2]+=s[3*i+2];}
    for(let i=0;i<nV;i++){const j=to[i],l=Math.hypot(q[3*j],q[3*j+1],q[3*j+2]);if(l>0){n[3*i]=q[3*j]/l;n[3*i+1]=q[3*j+1]/l;n[3*i+2]=q[3*j+2]/l;}}
  }
  const r=new T.BufferGeometry();r.setAttribute('position',g.attributes.position);r.setIndex(g.index);r.setAttribute('normal',new T.BufferAttribute(n,3));
  g.addEventListener('dispose',()=>r.dispose());return g.userData.smooth=r;
}
function sync(){   // the sets of the scene as they are now; false while there is none
  const L=o.layers(),b=o.box();if(!L||!b)return false;
  let ch=false;
  [[sS,L.safe],[sA,L.asym]].forEach(([m,g])=>{const s=g.children[0],q=s?smooth(s.geometry):none;if(m.geometry!==q){m.geometry=q;ch=true;}if(s){s.updateWorldMatrix(true,false);m.matrix.copy(s.matrixWorld);m.matrixWorld.copy(s.matrixWorld);}});
  if(ch){fresh=true;
    U.uC.value.copy(b.min).add(b.max).multiplyScalar(.5);U.uRad.value=.51*b.min.distanceTo(b.max);U.uZ0.value=b.min.z-2;}
  return sS.geometry!==none;
}
const halton=(i,b)=>{let f=1,r=0;while(i>0){f/=b;r+=f*(i%b);i=Math.floor(i/b);}return r;};
// direction i of the light in the round it, with its colour
function aim(i,it){
  const nK=6,nS=NL-nK,j=it*NL+i+1,d=U.uL.value[i],c=U.uLc.value[i];
  if(i<nK){const k=new V3(...st.key).normalize(),a=new V3(0,0,1).cross(k).normalize(),b=k.clone().cross(a),r=Math.sqrt((i+halton(it+1,2))/nK)*Math.tan(st.keySize),p=2*Math.PI*halton(j,3);
    d.copy(k).addScaledVector(a,r*Math.cos(p)).addScaledVector(b,r*Math.sin(p)).normalize();c.set(...st.keyCol).multiplyScalar(st.keyI/nK);}
  else{const z=st.skyLow+(1-st.skyLow)*(i-nK+halton(it+1,5))/nS,s=Math.sqrt(1-z*z),p=2*Math.PI*halton(j,7);d.set(s*Math.cos(p),s*Math.sin(p),z);
    c.set(...st.hor).lerp(new V3(...st.zen),Math.pow(Math.max(0,z),.6)).multiplyScalar(st.skyI*2*(1-st.skyLow)/nS);}
}
const oc=new T.OrthographicCamera(-1,1,1,-1,0,1);
function tile(i,it){   // map of depths of the light i; with it, in a new direction
  if(it!==undefined)aim(i,it);
  const r=U.uRad.value,d=U.uL.value[i],x=(i%ATL)*TILE,y=Math.floor(i/ATL)*TILE;
  oc.left=oc.bottom=-r;oc.right=oc.top=r;oc.near=0;oc.far=2*r;oc.up.set(Math.abs(d.z)>.95?1:0,0,Math.abs(d.z)>.95?0:1);oc.position.copy(U.uC.value).addScaledVector(d,r);oc.lookAt(U.uC.value);oc.updateMatrixWorld();oc.updateProjectionMatrix();
  U.uLm.value[i].multiplyMatrices(oc.projectionMatrix,oc.matrixWorldInverse);
  rtA.viewport.set(x,y,TILE,TILE);rtA.scissor.set(x,y,TILE,TILE);rtA.scissorTest=true;R.setRenderTarget(rtA);R.clear();
  const v=o.vis;if(v.safe&&!st.glass)pass(scS,mDepth,oc);else if(v.asym&&sA.geometry!==none)pass(scA,mDepth,oc);
}
function pass(sc,m,c){sc.overrideMaterial=m;R.render(sc,c);}

// ------------------------------ one picture ------------------------------
// s: fraction of the points of the screen in each direction; jx, jy: shift, in pixels; add: added to the ones before it
function draw(s,seed,jx,jy,taps,add){
  const cam=o.cam,v=o.vis,w=Math.max(2,Math.round(W*s)),h=Math.max(2,Math.round(H*s)),L=o.layers(),on=t=>{t.viewport.set(0,0,w,h);t.scissor.set(0,0,w,h);t.scissorTest=true;R.setRenderTarget(t);};
  let n=0;o.cutPlanes.forEach(p=>{if(p.constant>1e5)return;U.uCut.value[n++].set(-p.normal.x,-p.normal.y,-p.normal.z,p.constant);});U.uNc.value=n;U.uCorner.value=o.corner()&&n>1?1:0;
  lc.copy(cam,false);const D=cam.position.distanceTo(U.uC.value),r=U.uRad.value;lc.near=Math.max(.2,D-1.7*r);lc.far=D+2.6*r;
  const q=cam.view;lc.setViewOffset(q.fullWidth,q.fullHeight,q.offsetX+jx*q.fullWidth/w,q.offsetY+jy*q.fullHeight/h,q.width,q.height);lc.updateMatrixWorld();
  U.uCam.value.copy(cam.position);U.uInv.value.multiplyMatrices(lc.projectionMatrix,lc.matrixWorldInverse).invert();U.uPx.value=2*Math.tan(cam.fov*Math.PI/360)/h;U.uSize.value.set(w,h);U.uSeed.value=seed;U.uTaps.value=taps;
  const hasA=v.asym&&sA.geometry!==none,tr=v.traj&&L.traj.children.length>0||v.unctrl&&L.unctrl.children.length>0,rest=o.others(),hasT=tr||rest.some(m=>m.visible);
  U.uShowS.value=v.safe?1:0;U.uShowA.value=hasA?1:0;U.uTr.value=tr?1:0;U.uHasT.value=hasT?1:0;U.uStale.value=stale?1:0;
  on(rtB);R.clear();if(v.safe)pass(scS,mNormal,lc);
  on(rtR);R.clear();if(hasA)pass(scA,mNormal,lc);
  on(rtP);R.clear();if(n){if(v.safe){U.uOut.value=turn(sS.geometry);pass(scS,mCountS,lc);}if(hasA){U.uOut.value=turn(sA.geometry);pass(scA,mCountA,lc);}}
  if(hasT){on(rtT);R.clear();o.drawOthers(lc,w,h);}
  U.uRd.value=rtR.depthTexture;U.uTd.value=rtT.depthTexture;
  if(st.glass){on(rtG);R.clear();if(v.safe)pass(scS,mWalls,lc);}
  U.uB.value=rtB.texture;U.uBd.value=rtB.depthTexture;U.uR.value=rtR.texture;U.uPar.value=rtP.texture;U.uG.value=rtG.texture;U.uT.value=rtT.texture;U.uAtl.value=rtA.depthTexture;
  on(rtC);if(!add)R.clear();quad.material=mShade;R.render(qScene,qCam);
}
function show(k){U.uAcc.value=rtC.texture;U.uK.value=1/k;R.setRenderTarget(null);quad.material=mShow;R.render(qScene,qCam);}

// ------------------------------ frames ------------------------------
let fresh=true,stale=0,ptr=0,acc=0,last=0,busy='',K=o.mobile?2:4,mpx=o.mobile?.55e6:1.3e6;   // K: maps of depths per frame; mpx: points of the picture while it moves
const MIN=o.mobile?.18e6:.35e6,MAX=o.mobile?.9e6:2e6;
// moved: the view or the scene has changed since the last frame; move: something is moving, or was a moment ago; scn: the
// sets, their cuts or what is shown have changed. Returns true when the picture is finished
function frame(moved,move,scn){
  const t=performance.now(),dt=t-last;last=t;
  if(!sync())return false;
  // the work of each frame follows the speed of the machine
  if(busy&&dt<250){if(busy==='maps')K=dt<24?Math.min(NL,K+1):dt>50?Math.max(1,K>>1):K;else mpx=dt>40?Math.max(MIN,mpx*.85):dt<20?Math.min(MAX,mpx*1.05):mpx;}
  busy='';
  const ac=R.autoClear,col=R.getClearColor(new T.Color()),al=R.getClearAlpha();R.autoClear=false;R.setClearColor(0,0);R.shadowMap.needsUpdate=false;
  const end=v=>{R.autoClear=ac;R.setClearColor(col,al);return v;};
  if(size())moved=true;
  if(scn){stale=NL;moved=true;}
  let n=0;o.cutPlanes.forEach(p=>{if(p.constant>1e5)return;U.uCut.value[n++].set(-p.normal.x,-p.normal.y,-p.normal.z,p.constant);});U.uNc.value=n;U.uCorner.value=o.corner()&&n>1?1:0;   // for the maps too
  if(fresh){fresh=false;stale=0;ptr=0;for(let i=0;i<NL;i++)tile(i,0);moved=true;}
  const renew=()=>{busy='maps';for(let k=Math.min(stale,K);k>0;k--){tile(ptr);ptr=(ptr+1)%NL;stale--;}};
  if(moved||move){
    if(moved||stale){if(stale)renew();else busy='view';acc=0;const s=Math.min(1,Math.sqrt(mpx/(W*H)));draw(s,0,0,0,8,false);}
    show(1);return end(false);
  }
  if(stale){renew();draw(Math.min(1,Math.sqrt(mpx/(W*H))),0,0,0,8,false);acc=0;show(1);return end(false);}
  if(!acc){draw(1,0,0,0,20,false);acc=1;ptr=0;show(1);return end(false);}
  if(acc>=SAMPLES){show(acc);return end(true);}
  busy='maps';for(let k=0;k<K&&ptr<NL;k++)tile(ptr++,acc);
  if(ptr>=NL){draw(1,acc,halton(acc,2)-.5,halton(acc,3)-.5,20,true);acc++;ptr=0;}
  show(acc);return end(false);
}
return{set,frame,get dark(){return!!(st&&st.dark);},get name(){return name;},get state(){return{acc,stale,K,mpx,W,H};},set speed(k){K=k;}};
};
