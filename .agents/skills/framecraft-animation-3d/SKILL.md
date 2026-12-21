---
name: framecraft-animation-3d
description: Build procedural 3D and hybrid Framecraft reel scenes with coordinated mesh motion.
---

# Design a spatial or hybrid scene

Follow the 2D SVG design guidance to create a meaningful vector fallback. Use the mesh array to construct the actual subject from procedural boxes, spheres, cylinders, cones and toruses. Size is geometry dimensions in world units (for sphere the first value is radius, for cylinder the values are top radius, bottom radius and height, for cone radius and height, for torus radius and tube radius). Position, travel and rotation are ordered x, y, z. Rotation is radians. Keep the group around the world origin and within a roughly 10-unit wide viewport. The camera views the model from the positive x/y/z quadrant. Time derives from progress along the current scene. No unrestricted code, external GLTF URLs or other network assets.

Always return exactly three nonnegative numbers for each mesh size. Valid examples are box [2, 1, 0.04], sphere [0.5, 0, 0], cylinder [0, 0.6, 1], cone [0.6, 1, 0], and torus [0.6, 0.05, 0]. Every box axis must be positive. Use a thin positive thickness such as 0.04 for panes, rings made of boxes, and other flat-looking 3D parts. Use position, travel or rotation for direction instead of negative sizes. Check all dimensions before returning the design.

For hybrid scenes, reserve the middle of the SVG view for 3D objects. Put labels and annotations above or beside the render area. For pure 3D, use the SVG illustration for the fallback. Both renderers share the same caption overlay and aspect ratio.

Block a recognizable silhouette first. Add connected mechanical details, a contrasting focal part and a grounding surface sized to the subject. Avoid oversized floors that shrink the camera framing. Front is +Z and up is +Y. Match the scene action. Use matte, metal, gloss or glow finish intentionally. Use start and end as fractions of the shot, spin as total XYZ radians around the part center over this interval. Stage anticipation, action and a settling hold. Give attached parts matching travel and timing. For follow shots put the moving subject first. Check contact at both endpoints. Keep hybrid labels clear of the subject. Use the SVG layer for callouts and small diagrams, never an opaque duplicate over the model.
