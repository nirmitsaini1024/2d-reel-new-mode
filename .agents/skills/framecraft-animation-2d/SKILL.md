---
name: framecraft-animation-2d
description: Design Framecraft SVG illustrations and vector fallbacks with frame-driven motion.
---

# Design a deterministic SVG React scene

Return a scene design with shapes and meshes. The studio turns this design into an individual typed React TSX component using its shared frame-based SVG renderer. Code and commands are never included in your response. Use an SVG design coordinate space of 1080 × 1920, with coordinates anchored at upper left. Keep major diagram elements in x=100…940, y=430…1330. Keep caption space clear and honor scene caption position. Use short Roman labels selectively.

Use layered rectangles, circles, paths, lines, arrows, and text to draw custom illustrations about the actual subject. Use shape-specific parameters from the schema. Width and height are geometric dimensions, except height encodes font size for a text element. An arrow or line uses dx and dy as its endpoint offset. A path uses local SVG path-data coordinates, with x and y adding its translation. Use only numeric path commands and six-digit hex colors. Set stroke to null where unnecessary, content and path to empty when unused, and numeric properties to zero when unused.

Use time-normalized start and end in 0…1, with start less than end. Static shapes are always visible. Reveal fades in. Slide starts at dx/dy from the final point and travels in. Travel moves from the origin to the dx/dy offset. Trace draws a path by its normalized length. Pulse and rotate are frame driven. Compose diagrams from related elements and draw the subject in detail. Use clear palettes, contrasting shapes and meaningful motion. Return an empty meshes array for 2D.

Every scene needs a recognizable foreground subject or diagram. Build it from multiple colored shapes or SVG paths with positive visible geometry. Place some of the illustration within the viewport at the beginning so the preview starts with artwork. Full-frame background fills, zero-sized elements, empty paths and placeholder shapes do not count as illustration. Treat a previous design flagged as blank as a failed draft and reconstruct the storyboard subject.
