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


from math import sin,cos,pi,exp
import time
S.render.fps=30
S.frame_start,S.frame_end=1,180
S.render.resolution_percentage=100
S.render.image_settings.file_format='PNG'
S.render.image_settings.color_mode='RGB'
S.view_settings.exposure=-.18
if ENGINE=="EEVEE": S.eevee.shadow_ray_count=1
if ENGINE=="EEVEE" and hasattr(S.eevee,"use_raytracing"): S.eevee.use_raytracing=False
bg.inputs[0].default_value=hexc('#c5e5ff')
bg.inputs[1].default_value=.86
sun=bpy.data.lights.new('Friday morning','SUN')
sun.energy=2.5
sun.angle=.14
light=bpy.data.objects.new('Sun',sun)
S.collection.objects.link(light)
light.rotation_euler=(.4,-.55,-.25)
cream='fff0ce'
gold='ffb12e'
teal='167986'
ink='263446'
stone='e7bd89'
red='ed5041'
def box(c,x,y,z,w,h,d,angle=0,line=0):
    return obj('Masonry',g_box(w,h,d),mat_toon(c),(x,y,z),(0,0,angle),ink=line)
def disc(c,x,y,z,r,h,line=.004,top=None):
    return obj('Stonework',g_cyl(r if top is None else top,r,h,56),mat_toon(c),(x,y,z),ink=line)
def ball(c,x,y,z,r):
    return obj('Detail',g_sphere(r,12,8),mat_toon(c),(x,y,z),ink=0,smooth=True)
box('937d74',0,-.12,0,40,.2,40)
for j in range(-11,14):
    for i in range(-14,15):
        box(random.Random(43*j+i).choice(['dfbd9b','dcb998','edcda9','e8c5a2']),i*.94+j%2*.47,-.05,j*.57,.928,.1,.557)
for i in range(-5,6):
    x=i*3.6
    h=5+R()*3
    box(['ed8862','ffce71','71bbbb','f89e71','edbe89'][i%5],x,h/2,-9,3.57,h,4)
    for y in [2.65,h-.23,h]:box(cream,x,y,-9,3.68,.15,4.3)
    box('ad4641',x,h+.28,-9,3.72,.46,4.45)
    for a in [-1,0,1]:
        for y in [1.17,3.8,5.8]:
            if y+.85>h:continue
            u=x+a*1.06
            box(cream,u,y,-6.96,.88,1.48,.18)
            box('25445b',u,y,-6.84,.74,1.29,.09)
            box('528598',u,y-.13,-6.78,.65,.92,.04)
            box(cream,u,y,-6.74,.05,1.27,.05)
            box(cream,u,y+.15,-6.74,.73,.06,.05)
            box(cream,u,y-.74,-6.83,.99,.13,.38)
    for j in range(-5,6):
        c=cream if j%2 else red if i%2 else teal
        box(c,x+j*.3,2.36,-6.48,.3,.17,1.12)
        ball(c,x+j*.3,2.25,-5.96,.151)
for i in range(-3,4):
    x=i*4.2+2.1
    z=-4.8
    disc('b55236',x,.34,z,.39,.66,top=.54)
    disc('f79460',x,.62,z,.6,.16)
    disc('653a32',x,1.3,z,.14,1.6)
    for j in range(16):
        ball(['367c51','65a83e','98c845','497e39'][j%4],x+R()*1.45-.72,2.4+R()*1.36,z+R()-.5,.78)
    for j in range(12):ball(red if j%2 else gold,x+R()-.5,.78+R()*.18,z+.3,.12)
    x+=1.4
    z=-3.6
    disc(ink,x,1.55,z,.059,3.1)
    for y,r,h in [(.2,.16,.4),(2.9,.24,.12),(3.48,.29,.14),(3.62,.09,.24)]:disc(ink,x,y,z,r,h)
    disc('fff2a1',x,3.18,z,.197,.49)
    for j in range(5):box('aa5936',x-1,.52+j*.145,z,1.58,.115,.11)
    box('aa5936',x-1,.46,z+.22,1.58,.1,.53)
    for a in [-1,1]:box(ink,x-1+a*.61,.23,z+.16,.1,.46,.35)
for i in range(-24,25):
    x=i*.395
    y=4.25+.88*(1-cos(x*.77))
    box(ink,x,y,-4,.43,.026,.03,.56*sin(x*.77))
    obj('Bunting',g_cyl(.18,.002,.38,3),mat_toon([gold,red,teal,cream][i%4]),(x,y-.18,-4),ink=.002)
for c,y,r,h,rt in [('a67560',.065,1.64,.13,1.64),(stone,.158,1.55,.1,1.55),(cream,.3,.88,.2,.8),(teal,.42,.72,.104,.72),(stone,.7,.59,.49,.36),(gold,.93,.51,.103,.51),(stone,1.14,.53,.37,1.29),(teal,1.375,1.32,.13,1.32)]:
    disc(c,0,y,0,r,h,top=rt)
# Open, dry basin
for r,y,t,c in [(1.29,1.48,.105,stone),(1.35,1.6,.105,cream)]:
    obj('Carved rim',g_torus(r,t,80,12),mat_toon(c),(0,y,0),(P2,0,0),ink=.006,smooth=True)
disc('bd916d',0,1.444,0,1.22,.012,0)
disc(gold,0,1.465,0,.15,.03)
disc(ink,0,1.488,0,.095,.018)
for i in range(36):
    a=i*pi/18
    ball(gold,1.32*sin(a),1.373,1.32*cos(a),.048)
def smooth(t):
    t=max(0,min(1,t))
    return t*t*(3-2*t)
def key(o,f,loc,scale):
    o.location=loc
    o.scale=scale
    for prop in ['location','scale']:o.keyframe_insert(data_path=prop,frame=f)
for j in range(10):
    a=(j+.5)*pi/5
    x,z=2.14*sin(a),2.14*cos(a)
    delay=1.65+.09*(j%5)
    disc(ink,x,.025,z,.19,.05)
    disc(gold,x,.058,z,.14,.028)
    disc(ink,x,.08,z,.082,.02)
cam=bpy.data.objects.new('Plaza reveal',bpy.data.cameras.new('Portrait'))
S.collection.objects.link(cam)
S.camera=cam
cam.data.sensor_fit='VERTICAL'
cam.data.sensor_height=24
cam.data.lens=27
for ob in list(S.objects):
    outline=ob.modifiers.get('ink')
    if outline: ob.modifiers.remove(outline)
S.eevee.shadow_step_count=3
# Carved detailing, drain slots and scattered leaves
for radius in [.21,.235,1.04,1.07]:
    obj('Inset',g_torus(radius,.006,72,6),mat_toon('8f624b'),(0,1.451,0),(P2,0,0),ink=0)
for i in range(-2,3):box('a07143',i*.033,1.501,0,.012,.009,.125 if abs(i)==2 else .17)
for j in range(8):
    a=pi*j/4
    disc('fff1aa',.122*sin(a),1.481,.122*cos(a),.008,.006,0)
for i in range(65):
    a=R()*6.28;r=.32+.67*R()
    o=ball('a77651' if i%2 else 'e6bc88',r*cos(a),1.451,r*sin(a),.004+R()*.007)
    o.scale=(1,.15,1.5)
for j in range(3):
    leaf=ball(['c14f15','faa127','de721a'][j],0,0,0,1)
    for f in range(1,181):
        u=smooth((f-38-j*5)/45)
        leaf.location=(-.85+.34*j+1.03*u,1.469+.075*abs(sin(3*pi*u)),.23+.34*sin(j*2+u*5))
        leaf.scale=(.105,.012,.045)
        leaf.rotation_euler=(0,j+5*u,.32*sin(u*5*pi))
        for p in ('location','rotation_euler'):leaf.keyframe_insert(data_path=p,frame=f)
for col in ['bd916d',stone,cream,'dfbd9b','dcb998','edcda9','e8c5a2']:
    ma=mat_toon(col);nt=ma.node_tree; b=nt.nodes.get('Principled BSDF')
    n=nt.nodes.new('ShaderNodeTexNoise');n.inputs['Scale'].default_value=34
    ramp=nt.nodes.new('ShaderNodeValToRGB')
    for el,mult in zip(ramp.color_ramp.elements,[.53,1.24]):
        el.color=tuple(x*mult for x in hexc(col)[:3])+(1,)
    nt.links.new(n.outputs[0],ramp.inputs[0]);nt.links.new(ramp.outputs[0],b.inputs[0])
for i in range(56):
    x=R()*15-7.5
    leaf=ball(['ffbc4b','a6bf4e','e88028'][i%3],x,.012,R()*7-3,.055)
    leaf.scale=(1.35,.1,.54);leaf.rotation_euler.y=R()*5
# Darken at shoe contact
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
    bm=g_plane(height*.6,height)
    for face in bm.faces:
        for l in face.loops:
            uv=l[bm.loops.layers.uv.active].uv;uv.x/=10;uv.y/=9
    actor=obj(name.title(),bm,mat,(x,height*(.5-10/800)+.01,z),ink=0)
    for dx in [-.108,.108]:
        o=ball('684f42',x+dx,.003,z,.083);o.scale=(1.13,.044,.66)
    return actor
mech=cast('mechanic',-1.59,1.49,2.65)
mayor=cast('mayor',1.59,1.49,2.83)
for f,title in [(1,'The mechanic'),(46,'Bone dry'),(85,'The promise'),(134,'The speech')]:S.timeline_markers.new(title,frame=f)
for f in range(1,181):
    if f<46:
        u=(f-1)/44
        pos=(-2.25+1.23*u,-4.99+.72*u,1.77+.32*u)
        target=(-1.46+.13*u,-1.49,1.43+.22*u)
    elif f<85:
        u=(f-46)/38
        a=-.6+.95*u;r=2.38-1.27*u
        pos=(r*sin(a),-r*cos(a),5.55-1.47*u)
        target=(-.15+.22*u,0,1.44)
    elif f<134:
        u=(f-85)/48
        pos=(-1.67+3.18*u,-11.85+.54*u,4.58-1.62*u)
        target=(0,-.83,1.24+.11*u)
    else:
        u=(f-134)/46
        pos=(2.37-.97*u,-5.12+1.04*u,1.9+.34*u)
        target=(1.43+.16*u,-1.49,1.62+.24*u)
    cam.location=pos
    cam.rotation_euler=(Vector(target)-Vector(pos)).to_track_quat('-Z','Y').to_euler()
    for p in ['location','rotation_euler']:cam.keyframe_insert(data_path=p,frame=f)
    for o in [mech,mayor]:
        o.rotation_euler.y=math.atan2(pos[0]-o.location.x,-pos[1]-o.location.z)
        o.keyframe_insert(data_path='rotation_euler',frame=f)
S.frame_set(1)
S.render.filepath='//frames/'
S.render.use_persistent_data=True
S.render.image_settings.compression=15
S.render.resolution_percentage=100
S.render.use_file_extension=True
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,'DryFountain.blend'))
if '--check' in sys.argv:
    S.render.resolution_percentage=40
    S.eevee.taa_render_samples=2
    for f in [18,63,104,174,43,135]:
        S.frame_set(f)
        S.render.filepath=os.path.join(OUT,'test%d.png'%f)
        bpy.ops.render.render(write_still=True)
