# Blender stage, part 1: render setup, toon materials, ink outlines, geometry helpers.
# The 3D world is built from simple shapes in three.js Y-up coordinates (under ROOT) so the camera plan from the browser
# drops straight in. Characters stay 2D cards; everything else is real 3D.
# Run (after build.py):  blender -b -P scene.py -- --data data --out frames --frames 0-449 [--engine EEVEE|CYCLES|WORKBENCH] [--scale 1.0] [--samples 16] [--resume]
#              demo:     blender -b -P scene.py -- --demo --out demo        (no browser export needed: renders 3 stills of the example set)
import bpy, bmesh, json, math, os, sys, random
from mathutils import Vector, Quaternion, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(k, d):
    return argv[argv.index(k) + 1] if k in argv else d
DATA = os.path.abspath(arg('--data', 'out')); OUT = os.path.abspath(arg('--out', 'frames'))
ENGINE = arg('--engine', 'EEVEE'); SCALE = float(arg('--scale', '1')); SAMPLES = int(arg('--samples', '16'))
spec = arg('--frames', '0-449'); FR = []
for part in spec.split(','):
    if '-' in part: a, b = map(int, part.split('-')); FR += list(range(a, b + 1))
    else: FR.append(int(part))
RESUME = '--resume' in argv
INKX = float(arg('--ink', '2.6'))
os.makedirs(OUT, exist_ok=True)
DEMO = '--demo' in argv
FRAMES = [] if DEMO else json.load(open(os.path.join(DATA, 'frames.json')))
ASPECT = arg('--aspect', '9:16')   # 9:16 Shorts or 16:9 longform

bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.render.resolution_x, S.render.resolution_y = (int(1080 * SCALE), int(1920 * SCALE)) if ASPECT == '9:16' else (int(1920 * SCALE), int(1080 * SCALE))
S.render.fps = 30
S.render.image_settings.file_format = 'JPEG'; S.render.image_settings.quality = 95
S.view_settings.view_transform = 'Standard'; S.view_settings.look = 'None'; S.view_settings.exposure = 0.45
if ENGINE == 'WORKBENCH':   # fast motion proxy for the QA gate only
    S.render.engine = 'BLENDER_WORKBENCH'; S.display.shading.light = 'STUDIO'; S.display.shading.color_type = 'TEXTURE'
    S.display.render_aa = 'OFF'
elif ENGINE == 'CYCLES':
    S.render.engine = 'CYCLES'; S.cycles.samples = SAMPLES; S.cycles.use_denoising = True
    try:
        pref = bpy.context.preferences.addons['cycles'].preferences; pref.compute_device_type = 'CUDA'; pref.get_devices()
        for d in pref.devices: d.use = True
        S.cycles.device = 'GPU' if any(d.type != 'CPU' for d in pref.devices) else 'CPU'
    except Exception: S.cycles.device = 'CPU'
else:
    S.render.engine = 'BLENDER_EEVEE_NEXT'
    ee = S.eevee
    for k, v in [('taa_render_samples', SAMPLES), ('use_shadows', True), ('use_raytracing', True), ('shadow_ray_count', 2), ('shadow_step_count', 6), ('use_gtao', True)]:
        try: setattr(ee, k, v)
        except Exception: pass
    try: ee.ray_tracing_options.resolution_scale = '2'
    except Exception: pass

def hexc(h, a=1.0):
    h = h.lstrip('#'); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c) + (a,)   # sRGB -> linear

# ---------------- world light ----------------
W = bpy.data.worlds.new('W'); S.world = W; W.use_nodes = True
bg = W.node_tree.nodes['Background']; bg.inputs[0].default_value = hexc('#c9b8b0'); bg.inputs[1].default_value = 0.5

# ---------------- materials ----------------
MATS = {}
def mat_toon(col, rough=0.62, spec=0.18, emit=None, emit_s=0.0):
    key = ('t', col, rough, spec, emit, emit_s)
    if key in MATS: return MATS[key]
    m = bpy.data.materials.new('m_' + col); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = hexc(col); b.inputs['Roughness'].default_value = rough
    try: b.inputs['Specular IOR Level'].default_value = spec
    except Exception: pass
    if emit: b.inputs['Emission Color'].default_value = hexc(emit); b.inputs['Emission Strength'].default_value = emit_s
    MATS[key] = m; return m
def mat_emit(col, s=3.0):
    key = ('e', col, s)
    if key in MATS: return MATS[key]
    m = bpy.data.materials.new('e_' + col); m.use_nodes = True; nt = m.node_tree; nt.nodes.clear()
    o = nt.nodes.new('ShaderNodeOutputMaterial'); e = nt.nodes.new('ShaderNodeEmission'); e.inputs[0].default_value = hexc(col); e.inputs[1].default_value = s
    nt.links.new(e.outputs[0], o.inputs[0]); MATS[key] = m; return m
IMGS = {}
def img(path):
    if path not in IMGS: IMGS[path] = bpy.data.images.load(path, check_existing=True)
    return IMGS[path]
def mat_tex(name, rep=(1, 1), alpha=False, unlit=False, rough=0.62):
    key = ('x', name, rep, alpha, unlit)
    if key in MATS: return MATS[key]
    m = bpy.data.materials.new('x_' + name); m.use_nodes = True; nt = m.node_tree
    p = os.path.join(DATA, 'tex', name + '.png')
    if not os.path.exists(p): return mat_toon('#d9a32e' if name == 'coin' else '#8fbf6a' if name == 'bill' else '#e9e1d2')
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = img(p)
    if rep != (1, 1):
        tc = nt.nodes.new('ShaderNodeTexCoord'); mp = nt.nodes.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (rep[0], rep[1], 1)
        nt.links.new(tc.outputs['UV'], mp.inputs[0]); nt.links.new(mp.outputs[0], t.inputs[0])
    b = nt.nodes['Principled BSDF']; nt.links.new(t.outputs['Color'], b.inputs['Base Color']); b.inputs['Roughness'].default_value = rough
    if unlit: nt.links.new(t.outputs['Color'], b.inputs['Emission Color']); b.inputs['Emission Strength'].default_value = 0.12
    if alpha:
        nt.links.new(t.outputs['Alpha'], b.inputs['Alpha'])
        try: m.surface_render_method = 'DITHERED'
        except Exception: pass
    MATS[key] = m; return m
def mat_fade(col, emit=False):
    m = bpy.data.materials.new('f_' + col); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = hexc(col); b.inputs['Roughness'].default_value = 0.8
    if emit: b.inputs['Emission Color'].default_value = hexc(col); b.inputs['Emission Strength'].default_value = 1.2
    try: m.surface_render_method = 'BLENDED'
    except Exception: pass
    return m
def set_alpha(m, a): m.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = max(0.0, min(1.0, a))
# ink outline (inverted hull): dark where the hull faces away from us, invisible where it faces us
INK = bpy.data.materials.new('ink'); INK.use_nodes = True; nt = INK.node_tree; nt.nodes.clear()
_o = nt.nodes.new('ShaderNodeOutputMaterial'); _e = nt.nodes.new('ShaderNodeEmission'); _e.inputs[0].default_value = hexc('#1c1410'); _e.inputs[1].default_value = 1.0
_t = nt.nodes.new('ShaderNodeBsdfTransparent'); _g = nt.nodes.new('ShaderNodeNewGeometry'); _mx = nt.nodes.new('ShaderNodeMixShader')
nt.links.new(_g.outputs['Backfacing'], _mx.inputs[0]); nt.links.new(_e.outputs[0], _mx.inputs[1]); nt.links.new(_t.outputs[0], _mx.inputs[2]); nt.links.new(_mx.outputs[0], _o.inputs[0])
try: INK.surface_render_method = 'DITHERED'
except Exception: pass
INK.use_backface_culling = False
try: INK.use_backface_culling_shadow = True
except Exception: pass

# ---------------- geometry (built in three.js Y-up coordinates under a root rotated +90 deg on X) ----------------
ROOT = bpy.data.objects.new('ROOT', None); S.collection.objects.link(ROOT); ROOT.rotation_euler = (math.pi / 2, 0, 0)
def grp(name, loc=(0, 0, 0), rot=(0, 0, 0), parent=None):
    e = bpy.data.objects.new(name, None); S.collection.objects.link(e); e.parent = parent or ROOT; e.rotation_mode = 'ZYX'; e.location = loc; e.rotation_euler = rot; return e
def bm_rotx(bm, ang): bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(ang, 3, 'X'))
def g_box(w, h, d):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0, calc_uvs=True); bmesh.ops.scale(bm, vec=(w, h, d), verts=bm.verts); return bm
def g_cyl(rt, rb, h, seg=20, caps=True):
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=rb, radius2=rt, depth=h, calc_uvs=True); bm_rotx(bm, -math.pi / 2); return bm
def g_sphere(r, u=16, v=10):
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=r, calc_uvs=True); return bm
def g_plane(w, h):
    bm = bmesh.new(); vs = [bm.verts.new(p) for p in [(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)]]
    f = bm.faces.new(vs); uv = bm.loops.layers.uv.new()
    for l, c in zip(f.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]): l[uv].uv = c
    return bm
def g_circle(r, seg=48):
    bm = bmesh.new(); uv = bm.loops.layers.uv.new(); c = bm.verts.new((0, 0, 0)); ring = [bm.verts.new((math.cos(a) * r, math.sin(a) * r, 0)) for a in [i / seg * 2 * math.pi for i in range(seg)]]
    for i in range(seg):
        f = bm.faces.new([c, ring[i], ring[(i + 1) % seg]])
        for l in f.loops: x, y, _ = l.vert.co; l[uv].uv = (0.5 + x / (2 * r), 0.5 + y / (2 * r))
    return bm
def g_ring(ri, ro, seg=32):
    bm = bmesh.new(); A = [bm.verts.new((math.cos(i / seg * 2 * math.pi) * ri, math.sin(i / seg * 2 * math.pi) * ri, 0)) for i in range(seg)]
    B = [bm.verts.new((math.cos(i / seg * 2 * math.pi) * ro, math.sin(i / seg * 2 * math.pi) * ro, 0)) for i in range(seg)]
    for i in range(seg): bm.faces.new([A[i], B[i], B[(i + 1) % seg], A[(i + 1) % seg]])
    return bm
def g_torus(R, r, tseg=32, rseg=8, arc=2 * math.pi):
    bm = bmesh.new(); closed = arc >= 2 * math.pi - 1e-6; n = tseg if closed else tseg + 1; rows = []
    for i in range(n):
        a = i / tseg * arc; row = []
        for j in range(rseg):
            b = j / rseg * 2 * math.pi; row.append(bm.verts.new(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b))))
        rows.append(row)
    for i in range(tseg if closed else tseg):
        A, B = rows[i], rows[(i + 1) % n]
        for j in range(rseg): bm.faces.new([A[j], B[j], B[(j + 1) % rseg], A[(j + 1) % rseg]])
    return bm
def g_cone(r, h, seg=12, open_end=False):
    bm = bmesh.new(); bmesh.ops.create_cone(bm, cap_ends=not open_end, cap_tris=True, segments=seg, radius1=r, radius2=0.0, depth=h); bm_rotx(bm, -math.pi / 2); return bm
def g_octa(r):
    bm = bmesh.new(); P = [(r, 0, 0), (-r, 0, 0), (0, r, 0), (0, -r, 0), (0, 0, r), (0, 0, -r)]; v = [bm.verts.new(p) for p in P]
    for a, b, c in [(0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4), (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5)]: bm.faces.new([v[a], v[b], v[c]])
    return bm
def g_tube(pts, r, seg=8):
    bm = bmesh.new(); rings = []
    for i, p in enumerate(pts):
        p = Vector(p); d = (Vector(pts[min(i + 1, len(pts) - 1)]) - Vector(pts[max(i - 1, 0)])).normalized()
        up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0)); n1 = d.cross(up).normalized(); n2 = d.cross(n1)
        rings.append([bm.verts.new(p + (n1 * math.cos(j / seg * 6.283) + n2 * math.sin(j / seg * 6.283)) * r) for j in range(seg)])
    for i in range(len(rings) - 1):
        for j in range(seg): bm.faces.new([rings[i][j], rings[i + 1][j], rings[i + 1][(j + 1) % seg], rings[i][(j + 1) % seg]])
    return bm
MESHES = {}
def obj(name, bm, mats, loc=(0, 0, 0), rot=(0, 0, 0), parent=None, ink=0.012, share=None, smooth=False, shadow=True):
    if share and share in MESHES: me = MESHES[share]
    else:
        me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
        if smooth:
            for p in me.polygons: p.use_smooth = True
        for m in (mats if isinstance(mats, list) else [mats]): me.materials.append(m)
        if ink: me.materials.append(INK)
        if share: MESHES[share] = me
    o = bpy.data.objects.new(name, me); S.collection.objects.link(o); o.parent = parent or ROOT; o.rotation_mode = 'ZYX'; o.location = loc; o.rotation_euler = rot
    if ink:
        md = o.modifiers.new('ink', 'SOLIDIFY'); md.thickness = ink * INKX; md.offset = 1.0; md.use_flip_normals = True; md.use_rim = False
        md.material_offset = len(me.materials) - 1
    if not shadow:
        try: o.visible_shadow = False
        except Exception: pass
    return o
def mesh_from(bm, name='tmp'): return bm
R = random.Random(11).random
P2 = math.pi / 2
from math import sin,cos,pi,atan2,sqrt
import time
ROOT.rotation_euler=(0,0,0)
S.render.fps=30
S.frame_end=180
S.render.resolution_percentage=100
S.render.image_settings.file_format='PNG'
S.render.image_settings.color_mode='RGB'
S.render.image_settings.compression=12
S.view_settings.view_transform='AgX'
S.view_settings.look='AgX - Medium High Contrast'
S.view_settings.exposure=.22
S.eevee.use_raytracing=False
S.eevee.shadow_ray_count=1
S.eevee.shadow_step_count=4
S.render.use_persistent_data=True
rng=random.Random(382)
U=rng.uniform;choice=rng.choice
def smooth(x):
    x=min(1,max(x,0));return x*x*(3-2*x)
def e(t,a,b):return smooth((t-a)/(b-a))
def mix(a,b,u):return a+(b-a)*u
def V(a,b,u):return Vector(a).lerp(Vector(b),u)
def material(c):return mat_toon(c) if type(c)==str else c
def part(bm,c,loc,p=None,rot=(0,0,0),bevel=0,name='Detail',smooth=False):
    o=obj(name,bm,material(c),loc,rot,p,ink=0,smooth=smooth)
    if bevel:
        m=o.modifiers.new('Soft edge','BEVEL');m.width=bevel;m.segments=3;m.harden_normals=True
    return o
def B(c,x,y,z,w,d,h,p=None,b=0,r=(0,0,0)):return part(g_box(w,d,h),c,(x,y,z),p,r,b)
def O(c,x,y,z,w,d,h,p=None,n=16):
    o=part(g_sphere(1,n,max(6,n//2)),c,(x,y,z),p,smooth=True);o.scale=(w,d,h);return o
def C(c,x,y,z,rad,h,p=None,r=(0,0,0),seg=20):
    bm=g_cyl(rad,rad,h,seg);bm_rotx(bm,P2)
    return part(bm,c,(x,y,z),p,r)
def shape(name,verts,faces,c,p=None,smo=False):
    me=bpy.data.meshes.new(name);me.from_pydata(verts,[],faces);me.update();me.materials.append(material(c))
    o=bpy.data.objects.new(name,me);S.collection.objects.link(o);o.parent=p or ROOT
    if smo:me.polygons.foreach_set('use_smooth',[True]*len(faces))
    return o
def quad(points,c,p=None):return shape('Panel',points,[tuple(range(len(points)))],c,p)
def tube(c,pts,r,p=None):return part(g_tube(pts,r,8),c,(0,0,0),p)
def tex(c1,c2,k):
    m=mat_toon(c1);nt=m.node_tree
    co=nt.nodes.new('ShaderNodeTexCoord');n=nt.nodes.new('ShaderNodeTexNoise');n.inputs['Scale'].default_value=k;n.inputs['Detail'].default_value=4
    ramp=nt.nodes.new('ShaderNodeValToRGB')
    for el,col,val in zip(ramp.color_ramp.elements,[c1,c2],[.26,.75]):el.color=hexc(col);el.position=val
    nt.links.new(co.outputs['Object'],n.inputs[0]);nt.links.new(n.outputs[0],ramp.inputs[0]);nt.links.new(ramp.outputs[0],nt.nodes['Principled BSDF'].inputs[0])
    return m
black='191f2b';red='db2226';white='fff6db';steel='94a2ac';amber='ffb524';rubber='121322';wood='835337'
head=mat_emit('fff3bf',5);stop=mat_emit('ff2817',3)
sun=bpy.data.lights.new('Evening light','SUN');sun.energy=4.7;sun.angle=.095;sun.color=(1,.84,.65)
light=bpy.data.objects.new('West light',sun);S.collection.objects.link(light);light.rotation_euler=(.39,-.87,-.08)
bg.inputs[0].default_value=hexc('#afcafd');bg.inputs[1].default_value=.78
# Sky gradient and layers of distant hills
nt=W.node_tree;co=nt.nodes.new('ShaderNodeTexCoord');sep=nt.nodes.new('ShaderNodeSeparateXYZ');ramp=nt.nodes.new('ShaderNodeValToRGB')
nt.links.new(co.outputs['Normal'],sep.inputs[0])
add=nt.nodes.new('ShaderNodeMath');add.operation='MULTIPLY';add.inputs[1].default_value=-2.8;nt.links.new(sep.outputs['Z'],add.inputs[0]);nt.links.new(add.outputs[0],ramp.inputs[0])
ramp.color_ramp.elements[0].color=hexc('ffefce');ramp.color_ramp.elements[1].color=hexc('498fd0')
nt.links.new(ramp.outputs[0],bg.inputs[0])
for k,(dist,col) in enumerate([(226,'7192ae'),(183,'547d89'),(138,'537954'),(108,'7e994d')]):
    v=[];faces=[]
    for i in range(151):
        a=i*.027-2.1;h=(.78+.23*sin(a*10+k)+.14*sin(a*19+k*2)+.05*R())*[57,35,16,7][k]
        for fac,z in [(1,-4),(.98,h*.63),(1.08,h)]:v.append((fac*dist*sin(a),fac*dist*cos(a),z))
        if i:
            for l in [0,1]:
                j=i*3+l;faces.append((j-3,j,j+1,j-2))
    ridge=mat_emit(col,1.0)
    nodes=ridge.node_tree.nodes;links=ridge.node_tree.links
    tc=nodes.new('ShaderNodeTexCoord');ns=nodes.new('ShaderNodeTexNoise');ns.inputs['Scale'].default_value=.063
    cr=nodes.new('ShaderNodeValToRGB')
    for el,stren in zip(cr.color_ramp.elements,[.44,1.46]):el.color=tuple(xx*stren for xx in hexc(col)[:3])+(1,)
    links.new(tc.outputs['Object'],ns.inputs[0]);links.new(ns.outputs[0],cr.inputs[0]);links.new(cr.outputs[0],nodes['Emission'].inputs[0])
    shape('Distant ridge',v,faces,ridge,smo=True)
for i in range(10):
    a=-1.3+.3*i;cx=265*sin(a);cy=265*cos(a);cz=U(61,89)
    for j in range(7):O(mat_emit('fff1cf',1.8),cx+U(-24,24),cy,cz+U(-4,3),U(8,21),10,U(5,14))
field=tex('346623','9fc354',.53);asphalt=tex('39394a','79757b',18);ballast=tex('53433c','bd9c76',8)
B(field,0,22,-.25,290,230,.3)
B(asphalt,0,0,-.05,130,6.4,.16)
for s in [-1,1]:
    B(white,0,3*s,.033,105,.105,.005)
    for j in range(11):B(white,s*(5+j*4),0,.035,2,.092,.006)
    B(white,s*5.2,0,.038,.19,5.88,.01)
    for j in range(13):
        x=s*(6+j*2.9)
        B(wood,x,3.86,.59,.115,.12,1.38)
        for z in [.41,.86]: B('aa7850',x,3.84,z,2.89,.075,.115)
# The line enters the valley on a circular bend
def path(d):
    a=min(pi/2,max(0,(d-43)/40))
    return Vector((40*(1-cos(a))+max(0,d-43-20*pi),min(d,43)+40*sin(a),0)),a
def pt(d,x,z):
    v,a=path(d);return v+Vector((x*cos(a),-x*sin(a),z))
for x,w,z,c in [(0,4,.008,ballast),(-.79,.136,.09,'6f4432'),(.79,.136,.09,'6f4432'),(-.79,.087,.143,'a7afbd'),(.79,.087,.143,'a7afbd')]:
    vs=[];fa=[]
    for j in range(300):
        d=-26+j*.58;vs.extend([pt(d,x-w/2,z),pt(d,x+w/2,z)])
        if j:fa.append((2*j-2,2*j-1,2*j+1,2*j))
    shape('Track',vs,fa,c)
for j in range(-31,195):
    d=j*.71;v,a=path(d)
    if abs(d)>3.3:B('684839',v.x,v.y,.049,2.65,.245,.078,r=(0,0,-a))
for k in range(-13,33):
    if abs(k)<5:continue
    for side in [-1,1]:
        B('584339',.79*side,k*.71,.094,.34,.14,.043)
        for edge in [-1,1]:C('3e3433',.79*side+.127*edge,k*.71,.134,.028,.044,seg=6)
for j in range(-10,11):
    for x,w in [(0,1.37),(-1.49,1.2),(1.49,1.2)]:
        B(choice(['856448','987359','886951','9b7b5e']),x,j*.305,.083,w,.292,.112,b=.008)
        for s in [-1,1]:C(black,x+s*w*.39,j*.305,.142,.019,.008,seg=6)
for s in [-1,1]:
    B(white,0,3*s,.146,4.21,.102,.008)
    for j in range(7):
        y=6+j*10;x=s*5.7 if y<37 else -6.4-(1 if s==1 else 0)*5.3
        if y>=37 and s==1:continue
        C('584233',x,y,2.83,.088,5.9,seg=8);B(wood,x,y,5.23,1.45,.14,.14)
        for dx in [-.49,.49]:
            C(steel,x+dx,y,5.38,.06,.21)
            tube(black,[(x+dx,y+k,5.45-.012*k*(10-k)) for k in range(11)],.013)
# Clustered ground cover
for k,col in enumerate(['42651f','729836','9db642','dfaa39','f9d76b','e74329','fff0b8','8a7666','b3a694']):
    vs=[];fs=[]
    count=[6700,5900,5900,5200,5400,520,440,4400,3400][k]
    for j in range(count):
        x=choice([-1,1])*U(2.08,21);y=choice([-1,1])*U(3.24,14) if j%4==0 else U(3.25,42)
        if k in (3,4):x=U(5.9,18);y=U(5,37)
        if k>6:
            x=choice([-1,1])*U(.1,2.03);y=U(-10,29)
            if abs(y)<3.21:continue
            z=.012;h=U(.012,.056);w=h*1.2
        else:
            z=-.097;h=U(.17,.48) if k<3 else U(.48,.77);w=U(.025,.074)
            if k in (5,6):z=U(.14,.29);h=.085;w=.056
        i=len(vs);vs.extend([(x-w,y,z),(x+w,y,z),(x+.05,y+.03,z+h),(x,y-w,z),(x,y+w,z),(x-.02,y,z+h)])
        fs.extend([(i,i+1,i+2),(i+3,i+4,i+5)])
    shape('Meadow',vs,fs,col)
for j in range(34):
    x=choice([-1,1])*U(8,48);y=U(6,75)
    if x>0 and y>39:continue
    h=U(2.6,6)
    C(wood,x,y,h*.36,.21,h*.76,seg=9)
    for l in range(6):
        r=U(.21,.38)*h
        O(choice(['527d25','70902c','92b530','426837']),x+U(-1.1,1.1),y+U(-1,1),h*.74+U(-.4,1.3),r,r*.93,r*1.07,n=10)
for j in range(6):
    x=U(8,20);y=U(7,24)
    C('c79039',x,y,.77,.82,1.7,r=(0,P2,0))
    for dx in [-.52,.52]:C('876335',x+dx,y,.77,.83,.045,r=(0,P2,0))
# Signals with striped arms, crossbucks and alternating lamps
for s in [-1,1]:
    x=s*4.15;y=3.23*s
    C(steel,x,y,1.7,.085,3.48)
    B('596474',x,y,.55,.43,.43,1.11,b=.07)
    for a in [-.77,.77]:
        B(white,x,y,3.2,1.72,.09,.19,r=(0,a,0))
        for side in [-1,1]:B(red,x+side*.49,y-.055,3.2-side*.49*sin(a)/cos(a),.27,.02,.165,r=(0,a,0))
    for side in [-1,1]:
        C(black,x+.25*side,y,2.33,.237,.215,r=(P2,0,0))
        m=mat_emit('f71d12',2.6 if side==1 else 2.5)
        O(m,x+.25*side,y-.124,2.33,.153,.044,.153)
        strength=m.node_tree.nodes.get('Emission').inputs[1]
        for j in range(16):
            strength.default_value=3.6 if (j%2==0)==(side==1) else .12
            strength.keyframe_insert(data_path='default_value',frame=1+12*j)
    for j in range(12):B(red if j%2 else white,x,y-s*(j+.5)*.49,1.24,.135,.49,.155)
# Cars with shaped cabins, recessed glass and alloy wheels
def car(x,y,color,angle=0,hero=False):
    p=grp('Stalled hatchback' if hero else 'Traffic',(x,y,.147 if hero else .04),(0,0,angle))
    coat=mat_toon(color,.25,.5)
    glass=mat_toon('294760',.13,.55)
    B(coat,0,0,.63,4.13,1.76,.81,p,.205)
    B(black,0,0,.299,4.04,1.75,.15,p,.071)
    B(coat,.29,0,1.085,2.75,1.662,.35,p,.16)
    B(coat,.39,0,1.586,2.23,1.486,.126,p,.061)
    B(coat,-1.48,0,1.014,1.07,1.6,.096,p,.047,(0,-.09,0))
    for s in [-1,1]:
        corners=[(-1.33,.834,1.014),(-.66,.721,1.575),(1.44,.721,1.575),(1.83,.834,1.014)]
        quad([(a,s*b,c) for a,b,c in corners],coat,p)
        for x1,x2,x3,x4 in [(-1.15,-.62,.24,.24),(.34,.34,1.37,1.705)]:
            quad([(x1,s*.847,1.09),(x2,s*.742,1.52),(x3,s*.742,1.52),(x4,s*.847,1.09)],glass,p)
            quad([(x1+.026,s*.85,1.1),(x2+.029,s*.747,1.5),(x3-.035,s*.747,1.5)],'496e87',p)
        B(black,.28,s*.887,.76,.018,.014,.52,p)
        B(black,0,s*.89,.628,3.97,.033,.05,p,.012)
        for a in [.02,1.28]:B(black,a,.892*s,.933,.219,.049,.057,p,.02)
        O(coat,-.98,s*.961,1.11,.147,.128,.085,p)
        O(head,-2.023,s*.574,.814,.067,.214,.098,p)
        B(red,2.04,.64*s,.791,.067,.288,.207,p,.03)
        for a in [-1.36,1.35]:
            for radius,dy,c in [(.386,.809,rubber),(.248,.932,steel),(.191,.955,'3c4856'),(.097,.975,steel)]:
                C(c,a,s*dy,.39,radius,.221 if radius>.3 else .044,p,(P2,0,0),32)
            if hero:
                for j in range(6):
                    b=j*pi/3
                    B('bdcad3',a+.16*cos(b),s*.989,.39+.16*sin(b),.151,.032,.046,p,.01,(0,-b,0))
    for a,b in [(-1.33,-.66),(1.83,1.44)]:
        quad([(a,-.806,1.02),(a,.806,1.02),(b,.71,1.57),(b,-.71,1.57)],glass,p)
        for side in [-1,1]:tube(coat,[(a,side*.824,1.023),(b,side*.72,1.574)],.047,p)
    B(black,-2.061,0,.546,.03,.95,.167,p)
    B(white,-2.085,0,.545,.03,.423,.12,p)
    if hero:
        for a in [-.84,.84]:
            B(black,.28,a,.962,.012,.035,.216,p)
            for v in [-1.01,1.06]:B('17558b',v,a,.88,.014,.07,.204,p)
        for k in range(6):B(black,-2.103,.052*k-.136,.55,.009,.024,.064,p)
    return p
car(0,0,'1984de',hero=True)
for x,y,col in [(7.68,1.28,'da3927'),(-7.5,-1.35,'ffc23d'),(13.3,1.28,'f5e4b4'),(-13,-1.35,'337a6f')]:
    car(x,y,col,pi if x<0 else 0)
# Express multiple unit with articulated cars
for j in range(6):
    p=grp('Valley Express '+str(j+1))
    B('d7e2ef',0,0,1.91,3.12,13.73,3.12,p,.46)
    B('26354d',0,0,.54,2.73,13.49,.56,p,.22)
    B('bf2034',0,0,3.42,2.59,13.25,.24,p,.103)
    B(black,0,6.98,1.95,2.81,.31,2.7,p,.14)
    for s in [-1,1]:
        B('ce1733',1.557*s,0,1.33,.06,13.46,.36,p)
        B(amber,1.56*s,0,1.63,.043,13.46,.077,p)
        for k in range(9):B('1b2f4a',1.554*s,k*1.41-5.63,2.39,.091,1.21,.825,p,.04)
        for k in [-5.6,-4.4,4.4,5.6]:C(black,.86*s,k,.47,.396,.32,p,(0,P2,0))
    if j==0:
        for side in [-1,1]:
            C(black,.81*side,-6.63,.447,.355,.244,p,(0,P2,0))
            B('303842',.71*side,-6.58,.54,.41,2.49,.38,p,.10)
        O('ce1733',0,-6.4,1.72,1.61,2.96,1.642,p,28)
        O('11243f',0,-7.43,2.53,1.32,1.37,.759,p,28)
        O('e32632',0,-8.33,1.405,1.39,1.216,.945,p,26)
        B(black,0,-9.26,.759,1.51,.32,.329,p,.085)
        B('484c5c',0,-9.443,.739,.54,.18,.216,p,.042)
        B('0f2436',0,-8.887,2.59,.086,.15,1.04,p,.028)
        for side in [-1,1]:
            tube('f5cb71',[(0,-9.55,1.432),(.53*side,-9.435,1.32),(1.12*side,-9.019,1.39)],.044,p)
            for k in range(4):B(steel,.46*side,-9.43,.631+k*.068,.29,.012,.021,p)
        for s in [-1,1]:
            O(head,s*.79,-9.288,1.56,.26,.093,.142,p)
            O(head,s*.28,-8.11,3.163,.115,.107,.094,p)
    for f in range(1,181):
        t=(f-1)/30;d=138-20.25*t+j*14.07
        v1,a=path(d-7);v2,b=path(d+7)
        p.location=(v1+v2)*.5;p.rotation_euler.z=-(a+b)*.5
        p.keyframe_insert(data_path='location',frame=f);p.keyframe_insert(data_path='rotation_euler',frame=f)
# Steam from the bonnet, layered translucent sprites
def fade(c,alpha):
    m=bpy.data.materials.new('Steam');m.use_nodes=True
    nt=m.node_tree;nt.nodes.clear()
    out=nt.nodes.new('ShaderNodeOutputMaterial');mx=nt.nodes.new('ShaderNodeMixShader');tr=nt.nodes.new('ShaderNodeBsdfTransparent');em=nt.nodes.new('ShaderNodeEmission')
    em.inputs[0].default_value=hexc(c);em.inputs[1].default_value=1.65
    mx.inputs[0].default_value=alpha
    for a,b in [(tr.outputs[0],mx.inputs[1]),(em.outputs[0],mx.inputs[2]),(mx.outputs[0],out.inputs[0])]:nt.links.new(a,b)
    m.surface_render_method='BLENDED'
    return m
steam=fade('ffefe0',.073)
for j in range(19):
    o=O(steam,0,0,0,1,1,1,n=10);o.visible_shadow=False
    for f in range(1,181):
        t=(f-1)/30;u=(t*.72+j/19)%1
        r=(.058+.24*u)*(1-smooth((u-.59)/.41))
        o.location=(-1.69-.26*u+.10*sin(7*u+t*6+j),-.13+.097*sin(t*7+j),1.12+1.54*u)
        o.scale=(r,r,r*1.37)
        for key in ['location','scale']:o.keyframe_insert(data_path=key,frame=f)
def cast(name,x,z,height):
    im=bpy.data.images.load(os.path.join(OUT,name+'.png'));im.pack()
    mat=bpy.data.materials.new(name+' | animated ink')
    mat.use_nodes=True
    nt=mat.node_tree;nt.nodes.clear()
    def node(k):return nt.nodes.new('ShaderNode'+k)
    uv=node('TexCoord');shift=node('VectorMath');shift.operation='ADD'
    tex=node('TexImage');tex.image=im;tex.extension='CLIP'
    link=nt.links.new
    link(uv.outputs['UV'],shift.inputs[0]);link(shift.outputs[0],tex.inputs['Vector'])
    em=node('Emission');em.inputs[1].default_value=1.11
    link(tex.outputs[0],em.inputs[0])
    mix=node('MixShader');link(tex.outputs[1],mix.inputs[0]);link(node('BsdfTransparent').outputs[0],mix.inputs[1]);link(em.outputs[0],mix.inputs[2])
    link(mix.outputs[0],node('OutputMaterial').inputs[0])
    for i in range(90):
        shift.inputs[1].default_value=((i%10)/10,(8-i//10)/9,0)
        for f in [i*2+1,i*2+2]:shift.inputs[1].keyframe_insert(data_path='default_value',frame=f)
    bm=g_plane(height*420/720,height)
    for face in bm.faces:
        for l in face.loops:
            uv=l[bm.loops.layers.uv.active].uv;uv.x/=10;uv.y/=9
    actor=obj(name,bm,mat,ink=0)
    return actor
cam=bpy.data.objects.new('Chase camera',bpy.data.cameras.new('Portrait'));S.collection.objects.link(cam);S.camera=cam
cam.data.sensor_fit='VERTICAL';cam.data.sensor_height=24;cam.data.lens=28;cam.data.clip_end=410
cam.data.dof.use_dof=True;cam.data.dof.aperture_fstop=3.6
players=[]
for name,h in [('Father',2.35),('Daughter',1.84),('Helper',2.34)]:
    players.append((cast(name,0,0,h),h,O('493c34',0,0,0,.26,.115,.008)))
# Two-link arm and hand for the lift
sleeve=mat_emit('281e1e',.92)
upper=C(sleeve,0,0,0,.024,1)
lower=C(sleeve,0,0,0,.024,1)
hand=O(sleeve,0,0,0,1,1,1)
for f,title in [(93,'Express'),(120,'Rescue'),(1,'Crossing'),(22,'Stalled'),(74,'The bend'),(120,'Turn'),(143,'Lift'),(164,'Run')]:S.timeline_markers.new(title,frame=f)
for f in range(1,181):
    t=(f-1)/30;drop=1-e(t,-.065,.845);reveal=e(t,2.19,2.84);turn=e(t,3.85,4.82);lift=e(t,4.53,4.99);run=max(0,t-4.96);stride=run*run*1.67
    x=-1.29+.23*min(1,t)+.49*reveal-1.96*turn-.77*stride
    y=-5.81-1.07*reveal+1.0*turn-.92*run
    z=1.99-.15*min(1,t)+.69*reveal-.52*turn
    pos=V((x,y,z),(-5.8,-19.6,28.8),drop)
    target=V((-1.23-.38*reveal-.34*turn-1.08*stride,-1.18+.43*reveal-.82*turn+1.51*run,1.03+.43*reveal-.32*turn+.09*run),(0,.73,0),drop)
    if t>=5.46:
        a=e(t,5.46,5.86)
        pos=V(pos,(-3.05-.54*run,-2.91,1.49),a)
        target=V(target,(-1.72-stride,-1.9+2.04*run,1.07),a)
    insert=93<=f<=119
    if insert:
        nose,angle=path(138-20.25*t-8)
        pos=Vector((-4.3+.61*(t-3),29.2+4.28*(t-3),1.58))
        target=nose+Vector((.46,0,1.88))
    cam.location=pos;cam.rotation_euler=(target-pos).to_track_quat('-Z','Y').to_euler()
    cam.data.lens=26+2*e(t,.8,2.17)-4*reveal+4*turn-7*e(t,5.41,5.84)
    if insert:cam.data.lens=61-16*(t-3)
    cam.data.dof.focus_distance=(pos-target).length
    for prop in ['location','rotation_euler']:cam.keyframe_insert(data_path=prop,frame=f)
    cam.data.keyframe_insert(data_path='lens',frame=f);cam.data.dof.keyframe_insert(data_path='focus_distance',frame=f)
    bob=.083*abs(sin(run*15))
    coords=[(-.54-1.17*turn-stride,-1.18-.76*turn+2.04*run,.148+bob-.075*e(t,4.15,4.5)+.075*lift),(-1.87-.23*lift-stride,-1.62-.48*lift+2.04*run,.148+.62*lift+bob),(-2.84+.22*turn,-.53+3.37*turn,.04)]
    for j,(actor,h,shadow) in enumerate(players):
        X,Y,Z=coords[j]
        if j in [0,1] and X< -2.12:Z-=.105*e(-X,2.12,2.31)
        actor.location=(X,Y,Z+h*(.5-10/720))
        actor.rotation_euler=(P2,0,atan2(pos.x-X,Y-pos.y))
        shadow.location=(X,Y,(.15 if abs(X)<2.1 else .041))
        shadow.scale=(.25,.108,.006) if j!=1 or lift<.25 else (.001,.001,.001)
        for p in ['location','rotation_euler']:actor.keyframe_insert(data_path=p,frame=f)
        for p in ['location','scale']:shadow.keyframe_insert(data_path=p,frame=f)
    reach=e(t,4.23,4.57)
    a=Vector(coords[0])+Vector((-.111,-.069,1.21))
    b=Vector(coords[1])+Vector((-.096,-.105,.516))
    b=a.lerp(b,reach)
    elbow=a.lerp(b,.49)+Vector((.025,-.18*reach,-.128*reach))
    hand.location=b;hand.scale=(.046*reach,)*3
    for key in ['location','scale']:hand.keyframe_insert(data_path=key,frame=f)
    for o,q,w in [(upper,a,elbow),(lower,elbow,b)]:
        o.location=(q+w)*.5;o.rotation_euler=(w-q).to_track_quat('Z','Y').to_euler()
        o.scale=(reach,reach,(w-q).length+.025)
        for key in ['location','rotation_euler','scale']:o.keyframe_insert(data_path=key,frame=f)
S.use_nodes=True
graph=S.node_tree
graph.nodes.clear()
inp=graph.nodes.new('CompositorNodeRLayers')
out=graph.nodes.new('CompositorNodeComposite')
blur=graph.nodes.new('CompositorNodeDBlur')
blur.iterations=4
for f,v in [(1,0),(6,.017),(14,.06),(18,.079),(24,.003),(27,0),(65,0),(74,.027),(82,0),(92,0),(93,0),(119,0),(120,0),(129,.014),(143,0),(163,0),(171,.047),(178,0),(180,0)]:
    blur.zoom=v;blur.keyframe_insert(data_path='zoom',frame=f)
graph.links.new(inp.outputs[0],blur.inputs[0])
graph.links.new(blur.outputs[0],out.inputs[0])
S.frame_set(1)
S.render.filepath='//frames/'
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,'Crossing.blend'))
if '--check' in sys.argv:
    S.render.resolution_percentage=40;S.eevee.taa_render_samples=2
    for f in [148,163,169,175,180,96,1]:
        S.frame_set(f);S.render.filepath=os.path.join(OUT,'test%d.png'%f);bpy.ops.render.render(write_still=True)
