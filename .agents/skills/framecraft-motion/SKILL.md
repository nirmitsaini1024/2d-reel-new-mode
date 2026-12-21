---
name: framecraft-motion
description: Draw a Framecraft motion scene using timed Canvas layers.
---

Draw only the supplied approved shot. Follow the selected visual direction, use the example for drawing technique, and match recurring characters, proportions and palette to neighboring artwork. Keep all speech, timing, captions and transitions with Framecraft. Never draw subtitles. Reserve the specified caption area. Use readable labels at least 58px tall.

Return layers in back-to-front order. Each box is in 1080×1920 coordinates, start and end in scene seconds, null end runs to scene end. Use a full-frame code layer for the main illustration. Code is a plain JavaScript function body with ctx (Canvas 2D translated to box origin), t (seconds since layer start), u (0 to 1 progress), w, h, p (empty), M (helpers). M exposes clamp, lerp, pg(t,start,end), eo, eio, eback, rnd(seed), rr(ctx,x,y,w,h,r), circ(ctx,x,y,r), glow(ctx,x,y,r,rgb,alpha). Define other helpers locally. Use deterministic time-based drawing and balanced save/restore. No imports, network, browser APIs, timers, external assets, randomness, eval or state across frames. Built-in elements take paramsJson as a serialized JSON object. Correct any repairFeedback before returning.
