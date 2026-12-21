"""Render shot checks in a separate Blender process without saving scene changes."""
import json
import sys
from pathlib import Path

import bpy

job = Path(bpy.data.filepath).parent
shots = json.loads((job / 'plan.json').read_text())['scenes']
frames = set()
for shot in shots:
    start, end = shot['startFrame'], shot['endFrame']
    frames.update((start, (start + end) // 2, end))
if '--' in sys.argv:
    requested = set(map(int, sys.argv[sys.argv.index('--') + 1:]))
    if requested and not requested <= frames:
        raise ValueError('Expected first, middle or last frame of a shot')
    frames = requested or frames

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 4
scene.cycles.use_denoising = True
scene.render.resolution_percentage = 25
scene.render.image_settings.file_format = 'PNG'
(job / 'previews').mkdir(exist_ok=True)
for frame in sorted(frames):
    scene.frame_set(frame)
    scene.render.filepath = str(job / 'previews' / f'{frame:06}.png')
    bpy.ops.render.render(write_still=True)
