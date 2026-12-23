"""Pip the mango. Run in Blender 4.5 with -- followed by pose names or all."""
import bpy as b, math, json, sys
from pathlib import Path
from math import pi,sin,cos,sqrt
from mathutils import Vector as V
D=Path(__file__).resolve().parent
poses=json.loads((D/'cards/manifest.json').read_text())['poses']
b.ops.wm.read_factory_settings(use_empty=True)
S=b.context.scene;S.render.engine='CYCLES';S.cycles.samples=5;S.cycles.use_denoising=True
S.cycles.max_bounces=3;S.cycles.diffuse_bounces=1;S.cycles.sample_clamp_indirect=2
S.render.film_transparent=True;S.render.resolution_x=440;S.render.resolution_y=460
S.render.resolution_percentage=100;S.render.image_settings.color_mode='RGBA'
S.view_settings.view_transform='Khronos PBR Neutral'
S.world=b.data.worlds.new('Cool fill');S.world.color=(.33,.32,.35)
def link(name,data,parent=None):
 o=b.data.objects.new(name,data);S.collection.objects.link(o);o.parent=parent;return o
cam=link('Portrait',b.data.cameras.new('Portrait'));S.camera=cam
cam.location=(0,-12,2.12);cam.rotation_euler.x=pi/2;cam.data.type='ORTHO';cam.data.ortho_scale=4.6
for pos,power,size,tint in [((-3,-4,6),340,4,(1,.91,.79)),((3,-3,3),145,3,(.82,.92,1)),((2,2,5),405,3,(1,.89,.65)),((-3,1,2),180,2,(1,.76,.46))]:
 l=link('Softbox',b.data.lights.new('Softbox','AREA'));l.location=pos;l.data.energy=power;l.data.size=size;l.data.color=tint
 l.rotation_euler=(V((0,0,1.6))-l.location).to_track_quat('-Z','Y').to_euler()
def mat(name,h,r=.55):
 m=b.data.materials.new(name);m.use_fake_user=True;m.use_nodes=True;t=m.node_tree;bs=t.nodes.get('Principled BSDF')
 c=tuple((i/255)**2.2 for i in bytes.fromhex(h))+(1,)
 bs.inputs['Base Color'].default_value=c;bs.inputs['Roughness'].default_value=r
 bs.inputs['Specular IOR Level'].default_value=.25
 if name=='Skin':
  noise=t.nodes.new('ShaderNodeTexNoise');noise.inputs['Scale'].default_value=135
  bump=t.nodes.new('ShaderNodeBump');bump.inputs['Strength'].default_value=.18;bump.inputs['Distance'].default_value=.003
  t.links.new(noise.outputs['Fac'],bump.inputs['Height']);t.links.new(bump.outputs[0],bs.inputs['Normal'])
 return m
skin=mat('Skin','ff9e12');peach=mat('Sole','ed7218');cream=mat('Cream','ffda76')
mint=mat('Leaf','91d62c');green=mat('Leaflet','37a84d');vein=mat('Vein','c5ef62')
scarf=mat('Kerchief','00a8a1');hem=mat('Trim','42dcca');sun=mat('Star','ffda32')
brown=mat('Cocoa','572116');dark=mat('Pupil','220e19',.29);iris=mat('Iris','88411a',.34)
white=mat('Ivory','fff6df');shine=mat('Sparkle','ffffff');lip=mat('Mouth','601322');tongue=mat('Tongue','ff6070');pink=mat('Blush','ff774a')
book=mat('Blueberry','3845a5')
def vec(x):return V(x)*.01
def group(name,parent=None,loc=(0,0,0)):
 o=link(name,None,parent);o.location=vec(loc);o.empty_display_size=.08;return o
def mesh(name,parent,m,vs,fs):
 d=b.data.meshes.new(name);d.from_pydata([vec(v) for v in vs],[],fs);d.materials.append(m)
 for p in d.polygons:p.use_smooth=True
 return link(name,d,parent)
sphere=None
def ball(parent,m,pos,scale,tilt=0):
 global sphere
 if sphere is None:
  b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=32)
  ob=b.context.object;sphere=ob.data;sphere.use_fake_user=True;b.data.objects.remove(ob,do_unlink=True)
  for p in sphere.polygons:p.use_smooth=True
 o=link(m.name,sphere.copy(),parent);o.data.materials.append(m);o.location=vec(pos);o.scale=vec(scale);o.rotation_euler.y=tilt*pi/180;return o
def line(parent,m,points,r):
 d=b.data.curves.new(m.name,'CURVE');d.materials.append(m);d.dimensions='3D';d.bevel_depth=r*.01;d.bevel_resolution=4;d.use_fill_caps=True
 sp=d.splines.new('BEZIER');sp.bezier_points.add(len(points)-1)
 for p,v in zip(sp.bezier_points,points):
  p.co=vec(v[:3]);p.handle_left_type=p.handle_right_type='AUTO';p.radius=v[3] if len(v)>3 else 1
 return link(m.name,d,parent)
def patch(parent,m,func,n=40,k=12):
 vs=[func(i/n,j/k) for i in range(n+1) for j in range(k+1)]
 fs=[]
 for i in range(n):
  for j in range(k):
   a=i*(k+1)+j;fs.append((a,a+k+1,a+k+2,a+1))
 return mesh(m.name,parent,m,vs,fs)
def badge(parent,x,y,z,r):
 vs=[(x,y-4,z)]+[(x+sin(i*pi/5)*(r if i%2==0 else r*.56),y,z+cos(i*pi/5)*(r if i%2==0 else r*.56)) for i in range(10)]
 ob=mesh('Star pin',parent,sun,vs,[(0,i+1,(i+1)%10+1) for i in range(10)])
 ob.modifiers.new('Depth','SOLIDIFY').thickness=.035;be=ob.modifiers.new('Soft','BEVEL');be.width=.018;be.segments=4
def surface(x,z):return -96*sqrt(max(.02,1-(x/112)**2-((z-164)/123)**2))
def face(p,e,blink,talk,read):
 for s in [-1,1]:
  x=s*43;z=200;y=surface(x,z)
  closed=blink or e in ('laugh','sleepy') or (e=='wink' and s<0)
  if closed:
   h=-7 if blink or e=='sleepy' else 9
   line(p,brown,[(x+i*19,surface(x+i*19,z+h*(1-i*i))-3,z+h*(1-i*i),1-.78*abs(i)**4) for i in [-1,-.55,0,.55,1]],4.2)
  else:
   h=14 if e in ('bored','stern') else 26 if e=='shock' else 24
   ob=ball(p,white,(x,y+2,z),(22,12,h));ob.rotation_euler.z=s*.36
   dx=5 if e in ('think','smirk') else -s*2;dz=-5 if read else 5 if e=='think' else 0
   u=x+dx;v=z+dz;size=min(h*.84,16 if e!='shock' else 13)
   for a,bm,off in [(1,iris,0),(.82,dark,3)]:
    ob=ball(p,bm,(u,y-9-off,v+off*.7),(size*a,5,size*a*1.13));ob.rotation_euler.z=s*.31
   for i,j,r in [(-.34,.5,.25),(.32,-.26,.115)]:
    ball(p,shine,(u+i*size,y-16+s*i*size*.31,v+j*size),(r*size,2,r*size))
  sl=10 if e in ('angry','stern') else -8 if e in ('nervous','shock') else 0
  bz=231+(6 if e in ('shock','nervous') or (e in ('think','smirk') and s==1) else -10 if e in ('angry','stern') else 0)
  line(p,brown,[(x+s*i*14,surface(x+s*i*14,bz+5*(1-i*i)+sl*i)-2,bz+5*(1-i*i)+sl*i,1-.82*abs(i)**3) for i in [-1,-.5,0,.5,1]],3.1)
  cheek=ball(p,pink,(s*72,surface(72,169)+1,169),(18,3,9),-s*8);cheek.rotation_euler.z=s*.63
  for a,h in [(-7,1),(0,4),(7,0)]:
   xx=s*(71+a);ball(p,cream,(xx,surface(xx,169+h)-2.6,169+h),(1.9,1.8,1.9))
 if e in ('shock','sleepy') or talk:
  h=16 if e=='shock' else 7 if e=='sleepy' else 5+talk*10
  ball(p,lip,(0,-96,165),(h*.78,3,h));ball(p,tongue,(0,-98.6,165-h*.56),(h*.5,1,h*.24))
 elif e in ('grin','laugh','beam','wink'):
  w=35 if e in ('laugh','beam') else 30;h=32 if e in ('laugh','beam') else 25
  def mouth(u,v,depth):
   a=2*u-1;x=w*a;z=174-6*(1-a*a)-h*(1-a*a)**.65*v
   return (x,surface(x,z)-depth,z)
  patch(p,lip,lambda u,v:mouth(u,v,2))
  patch(p,white,lambda u,v:mouth(.14+.72*u,v*.27*(4*u*(1-u))**.5,2.7))
  patch(p,tongue,lambda u,v:mouth(.18+.64*u,.94-v*.31*(4*u*(1-u))**.7,2.8))
 else:
  w,h={'smile':(24,10),'smirk':(19,6),'think':(10,-2),'bored':(13,0),'nervous':(14,-5),'angry':(18,-7),'stern':(15,-3)}.get(e,(13,4))
  pts=[]
  for i in range(-5,6):
   a=i/5;x=w*a+(8 if e=='think' else 0);z=162+h*a*a+(6*a if e=='smirk' else 0)
   pts.append((x,surface(x,z)-2,z,1-.65*a**6))
  line(p,brown,pts,2.6)
def build(q):
 name=q['name'];e=q['expr'];sit=q.get('pose')=='sit' or name=='read';jump=name=='jump';run=name.startswith('run') or name=='dash';walk='walk' in q or run
 t=q.get('walk',.19)*2*pi;phase=sin(t);bob=(13 if run else 5)*phase**2 if walk else 0
 root=group('Pip • '+name);root.location.z=(36 if jump else 0)*.01
 p=group('Fruit',root,(0,0,164+bob-(37 if sit else 0)))
 core=group('Body',p,(0,0,-164))
 p.rotation_euler.z=(.55 if walk else -.23 if name=='hello' else .13 if name=='curious' else 0)
 p.rotation_euler.y=(.14 if run else -.16 if jump else .1 if name in ('hello','curious') else 0)
 ball(core,skin,(0,0,164),(112,96,123))
 patch(core,cream,lambda u,v: (lambda x,z:(x,surface(x,z)-.8,z))(57*sin(2*pi*u)*v,86+32*cos(2*pi*u)*v))
 face(core,e,q.get('blink'),q.get('talk'),name=='read')
 # Two folded blades with raised veins
 for s,length,h,m in [(1,71,60,green),(-1,56,33,mint)]:
  def leaf(u,v):
   w=sin(pi*u)**.79;f=(v*2-1)*w;return (s*(length*u-13*f),-7*u+9*abs(f)+5*w,282+h*u+20*w+19*f)
  o=patch(core,m,leaf);o.modifiers.new('Flesh','SOLIDIFY').thickness=.042
  line(core,vein,[(*leaf(i/10,.5)[:1],leaf(i/10,.5)[1]-1.7,leaf(i/10,.5)[2],1-i/11) for i in range(10)],1.8)
 # Neckerchief
 def band(u,v):
  a=2*pi*u;z=117+14*v-10*max(0,cos(a))**5+2*sin(a*2)
  r=sqrt(1-((z-164)/123)**2)+.038+.034*sin(pi*v)
  return (112*r*sin(a),-96*r*cos(a),z)
 patch(core,scarf,band,96,16)
 line(core,hem,[(*band(i/60,.17),) for i in range(61)],1.45)
 ball(core,scarf,(0,-93,112),(20,6,19));badge(core,0,-101,113,15)
 for i in (-1,1):ball(core,scarf,(-100,20,118+12*i),(33,7,10),i*27)
 for s in (-1,1):
  leg=group('Leg',root);x=(16 if walk else 43)*s
  if sit:
   ball(leg,skin,(s*50,-51,26),(31,44,26));ball(leg,peach,(s*60,-85,26),(27,17,25),s*25)
   ball(leg,cream,(s*60,-100,26),(18,3,17))
  else:
   step=phase*s if walk else 0
   footx=x+(101 if run else 66)*step
   lift=(24 if run else 16)*max(0,-s*cos(t))+(11 if run else 0)*step**2
   if jump:footx=x-27;lift=24 if s==-1 else 0
   y=34*s if walk else -9
   line(leg,skin,[(x,0,71+bob,1.05),((x+footx)*.5+(14 if walk else 0),y*.55,44+lift*.65+bob,1),(footx,y,15+lift,.94)],18)
   ball(leg,peach,(footx+(6 if walk else s*4),y-6,15+lift),(26,28,15),-step*27)
  act=q.get('L' if s<0 else 'R','hang')
  if name=='hello' and s==1:act='wave'
  if name=='curious' and s==-1:act='chin'
  if jump:act='up'
  if name=='read':act='read'
  if name=='gasp':act='cheek'
  elbow,hand={
   'hang':((121,-11,110),(134,-25,87)), 'up':((135,-10,171),(160,-24,207)),
   'point':((137,-16,142),(170,-27,146)), 'wave':((141,-12,158),(153,-21,203)),
   'hip':((137,-19,104),(101,-61,98)), 'thumb':((130,-14,113),(145,-53,151)),
   'hold':((116,-49,110),(59,-107,112)), 'cross':((98,-65,102),(-30,-111+(s*12),116+s*12)),
   'chin':((89,-82,95),(21,-109,145)), 'cheek':((113,-63,122),(76,-91,162)),
   'read':((114,-58,98),(83,-158,102))}[act]
  if walk:
   d=-phase*s;elbow=(117,-16-52*d,107+17*abs(d));hand=(118-39*d,-30-87*d,90+38*d*d+22*run)
  def side(a):return (s*a[0],a[1],a[2])
  arm=group('Arm '+str(s),core)
  line(arm,skin,[(s*89,0,143,1.12),(*side(elbow),1),(*side(hand),.92)],16)
  x,y,z=side(hand);ball(arm,skin,(x,y,z),(19,17,20))
  if act in ('wave','up') and not walk:
   for i in [-1,0,1]:ball(arm,skin,(x+i*10,y,z+13-abs(i)*3),(8,13,14),i*13)
  if act=='point' and not walk:ball(arm,skin,(x+s*16,y, z+6),(21,11,9),-6*s)
  dx,dz=(-14*s,3) if act in ('wave','up','hang') else (4*s,18) if act=='thumb' else (-9*s,9)
  ball(arm,skin,(x+dx,y-9,z+dz),(9,10,16 if act=='thumb' else 10),s*18)
 if name=='read':
  for s in [-1,1]:
   for m,w,z in [(book,84,0),(white,78,4)]:
    b.ops.mesh.primitive_cube_add()
    o=b.context.object;o.parent=core;o.name='Storybook';o.location=vec((s*w/2,-139 if m==book else -126,102+z))
    for v in o.data.vertices:v.co=vec((v.co.x*w/2,v.co.y*6,v.co.z*36+s*v.co.x*11))
    o.data.materials.append(m);be=o.modifiers.new('Rounded corners','BEVEL');be.width=.038;be.segments=4
  badge(core,41,-148,104,15)
 return root
args=sys.argv[sys.argv.index('--')+1:]
for q in poses:
 if q['name'] not in args and 'all' not in args:continue
 path=D/'cards'/q['file']
 if 'missing' in args and path.exists():continue
 root=build(q);S.render.filepath=str(path)
 if q['name']=='hello':
  b.context.preferences.filepaths.save_version=0
  b.ops.wm.save_as_mainfile(filepath=str(D/'Pip.blend'))
 b.ops.render.render(write_still=True)
 b.data.batch_remove(list(root.children_recursive)+[root])
 b.data.orphans_purge(do_recursive=True)
