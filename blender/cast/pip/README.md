# Pip the mango

Pip is a little golden mango with two leaves, a teal scarf, a star pin and peach freckles. Use the same design across stories.

## Using Pip in Framecraft

In the updated 2d project, select Blender mode and choose Pip under Lead character. Restart the server to load the updated backend. Older projects continue to use Kabir unless you change the selection and rebuild their scenes.

For a solo reel, include “Pip is the only character. Keep the props and scenery inanimate.” in Additional instructions.

## Using the cards

The 145 transparent PNGs are 440 × 460. The origin is 220 pixels from the left and 442 pixels from the top. Use the ground origin for sitting and reading too. The raised jump pose includes its own lift. Read cards/manifest.json for the filename and pose data.

There are 112 expression and gesture combinations, nine blink and speech poses, two sitting poses, eight walk phases, eight run phases, and six extra actions. Try hello, curious, read, gasp, dash and jump. Advance the eight walk or run phases in order on a loop. Flip the card horizontally for leftward motion.

## Making more poses

Pip.blend contains the modeled waving pose, with separate objects and curves. It has no armature. The generator in pip_model.py uses Blender 4.5 and builds each 3D pose from the manifest. Keep a backup before rerendering edited artwork. Run these commands from this folder with Blender available on PATH.

```bash
blender -b --python-exit-code 1 -P pip_model.py -- read jump
blender -b --python-exit-code 1 -P pip_model.py -- all missing
```

Regenerating hello also saves Pip.blend. Running all without missing regenerates every card.
