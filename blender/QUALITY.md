# Blender reel production standard

You build one Blender film for a Framecraft reel. The studio already owns research, the approved script, the
narration, the storyboard timing, captions, final rendering, encoding and the narration mix. Your job is the
3D world, the character staging and the camera, saved as a single `scene.blend`.

## Inputs in the build workspace
- `job.json`: canvas (`width`, `height`, `fps`, `totalFrames`), project topic and instructions, the lead.
- `plan.json`: the approved storyboard as contiguous shots. Each shot has `startFrame`/`endFrame` (1-based,
  inclusive), the narration it covers (`script`), `visualDescription`, `animation`, `objects` and `camera`.
  Shot timing is locked to the narration. Never change a shot's frame range.
- `cast/lead/`: the locked lead's pose cards (`manifest.json` lists every card, its expression and arm pose,
  and the foot anchor pixel). Studio-rendered; read-only.
- `repair.md` (only on a retry): the previous failure. Fix that first.

## Style kit (read before building)
`KIT` below is the `kit/` folder next to this file.
- `KIT/RULEBOOK.md` and `KIT/docs/01_STYLE_BIBLE.md`: the look, motion layers, camera and set rules. Follow them,
  except where this file overrides them (cast, audio, captions, voice and render location are owned by the studio).
- `KIT/docs/07_RICKS_DEEP_STUDY.md`, `KIT/docs/08_SET_QUALITY_CELYXI_STUDY.md`, `KIT/docs/05_LESSONS_AND_FEEDBACK.md`.
- `KIT/blender/parts/*.py`: reusable toon materials, ink outline, props, 3D FX and character-card helpers.
- `KIT/characters/rick.js` (+ `rick_ext.js`): the locked stick-character renderer.
- `../reference/train-scene.py`, `../reference/fountain-scene.py` and `../reference/test*.png`: a previous
  successful production (sprite atlas UV animation, card rigging, camera facing, depth). Match or exceed it.

## Characters
1. **The lead is locked.** Every shot that features the main character uses the cards in `cast/lead/` unchanged:
   same outfit, colors, proportions and face style. Do not redraw, recolor or restyle the lead, and do not
   invent a different protagonist. Pick cards by expression and arm pose to act each line; switch cards on the
   narration beat, use the blink/talk cards for the face layer and the walk/run cycles for movement. Flip the card
   horizontally for the opposite facing.
   When job.json selects Pip, keep the original mango colors and shading. Pip has extra hello, jump, dash,
   curious, read and gasp cards. The book is already part of read. Use a floor anchor for the seated poses.
   Keep the leaves in frame. Use playful, rounded sets and readable staging for young children.
2. **Supporting characters** use the same locked style. Write `cast/spec.json` as
   `[{"id":"mayor","name":"Mayor","outfit":{...}}]` with outfit fields from rick.js (outfit, top, pants, shoes,
   hat, hatCol, hairStyle, hair, beard, moustache, glasses, kid, ...) and run
   `node CAST_SCRIPT cast cast/spec.json cast/extra` to get pose cards in the same format as the lead.
   Never give a supporting character the lead's outfit.
3. Only characters are 2D cards. Everything else is real 3D geometry with the ink outline. Human stick faces stay pure white
   and unlit: scene lights and grades never tint the character cards.
4. Pack every card image into the .blend.

## The film
- Build real, layered Blender 3D sets: detailed foreground, midground and background, modeled props, textured
  surfaces, directional shadows, atmospheric depth and something alive in every set. No flat backdrops and no
  empty primitive-only sets.
- Every shot acts out its narration: the character does what the line says, on the line. Something moves every
  frame; the camera glides between compositions with motivated moves, reveals and parallax and never parks.
- The studio overlays captions on the lower part of the frame (from about 74% of the height down). Keep faces
  and key story action above that band.
- No text overlays, subtitles, logos or burned-in captions. In-world signs and labelled props are welcome.
- No audio. Do not add voice, music or sound and do not call paid or external services.
- One self-contained `scene.blend` covering every frame (camera cuts allowed). Frame range exactly
  `1..totalFrames`, active camera set, resolution `width × height` at 100%, `fps` from job.json.
- Modern EEVEE: `BLENDER_EEVEE` on Blender 5, `BLENDER_EEVEE_NEXT` on 4.2–4.5. At least 4 render samples,
  AgX or a fitting grade, tuned world and sun lighting, optional DOF and motion blur.
- Animation must be deterministic and random-access: bake anything simulated and never rely on earlier frames
  having been evaluated.

## Checks before you finish
- Render previews of the first, middle and last frame of every shot: `(startFrame + endFrame) // 2` is the middle.
  Run `BLENDER -b scene.blend --python-exit-code 1 -P PREVIEW_SCRIPT` from the workspace (CPU Cycles at 25%
  size, written to `previews/` as six-digit global frame numbers such as `previews/000001.png`). Append
  `-- 1 45 90` to render only those frames. Never save the preview settings into `scene.blend`.
- Look at every preview. Fix empty, cropped, hat-only, over-zoomed or off-model frames, characters floating
  above or sinking into the ground, cameras inside walls and missing lead appearances, then render the previews again.
- Do not render the full animation. The studio renders, validates and encodes every frame itself.
- Do not modify files outside the workspace.
