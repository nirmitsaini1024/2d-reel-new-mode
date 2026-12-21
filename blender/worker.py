# Run inside Blender; owns all final frame output. The AI provider only builds the scene.
import bpy, os, sys, json, time
from pathlib import Path
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from pngcheck import valid_png
job=Path(sys.argv[sys.argv.index('--')+1]).resolve()
spec=json.loads((job/'job.json').read_text())
scene=bpy.context.scene
w,h=spec['width'],spec['height'];total=spec['totalFrames']
if not scene.camera:raise RuntimeError('No active camera')
if scene.frame_start!=1 or scene.frame_end!=total:raise RuntimeError(f'Expected frame range 1–{total}, got {scene.frame_start}–{scene.frame_end}')
# Blender 5 uses the original EEVEE identifier for the modern renderer.
if bpy.app.version < (4, 2, 0) or scene.render.engine not in ('BLENDER_EEVEE_NEXT','BLENDER_EEVEE'):
    raise RuntimeError('Final scene requires EEVEE Next (Blender 4.2 or newer)')
scene.render.resolution_x=w;scene.render.resolution_y=h;scene.render.resolution_percentage=100
scene.render.fps=spec['fps'];scene.render.fps_base=1
scene.eevee.taa_render_samples=max(4,scene.eevee.taa_render_samples)
scene.render.image_settings.file_format='PNG';scene.render.image_settings.color_mode='RGB';scene.render.image_settings.color_depth='8';scene.render.use_file_extension=True
scene.render.use_persistent_data=True
if '--validate' in sys.argv:
    for f in [1,total]+[x['startFrame'] for x in json.loads((job/'plan.json').read_text())['scenes']]:
        scene.frame_set(f)
        if scene.camera is None:raise RuntimeError(f'Missing camera at frame {f}')
    if not any(o.type=='MESH' for o in scene.objects):raise RuntimeError('No modeled environment')
    # The film must be self-contained and must stage the locked lead from the studio's cards.
    unpacked=[i.name for i in bpy.data.images if i.source in ('FILE','SEQUENCE','MOVIE') and not i.packed_file]
    if unpacked:raise RuntimeError('Pack all images into scene.blend. Unpacked: '+', '.join(unpacked[:8]))
    if not any('cast/lead/' in i.filepath.replace('\\','/') for i in bpy.data.images):
        raise RuntimeError('scene.blend does not use the locked lead cards from cast/lead/.')
    print('FRAMECRAFT_VALID',flush=True);sys.exit(0)
frames=job/'frames';frames.mkdir(exist_ok=True)
for f in range(1,total+1):
    target=frames/f'{f:06}.png'
    if target.exists() and valid_png(target,w,h):continue
    if target.exists():target.unlink()
    scene.frame_set(f);start=time.monotonic()
    temp=frames/'.current.part.png'
    temp.unlink(missing_ok=True);scene.render.filepath=str(temp)
    bpy.ops.render.render(write_still=True)
    if not valid_png(temp,w,h):raise RuntimeError(f'Frame {f} failed PNG validation')
    with temp.open('rb') as fp:os.fsync(fp.fileno())
    os.replace(temp,target)
    d=os.open(frames,os.O_DIRECTORY);os.fsync(d);os.close(d)
    print('FRAMECRAFT_FRAME '+json.dumps({'frame':f,'seconds':time.monotonic()-start}),flush=True)
