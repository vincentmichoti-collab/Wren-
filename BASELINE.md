# Baseline: chess on lichess, Claude as Wren's model (16 Dec 2026)

How: `companion/brain.mjs` serves an OpenAI-compatible endpoint; Wren's default model is `claude-bridge`, so every
request of Wren's own agent loop (prompt, tools, glance, history, gates) comes to Claude and is measured as sent.
Build: branch `wren-v4` at e49454d. Task: "Play chess on lichess.org against the computer: level 3, me as White,
unlimited time. Play the first 10 moves, then stop and tell me the position." Stopped after 1.e4 (enough to see the
pattern; finishing would have cost ~9 more image turns).

## Numbers

| Turn | Request chars | Messages chars | Images | Calls | What |
|---|---|---|---|---|---|
| 1 | 9,655 | 335 | 0 | 2 | navigate + look |
| 2 | 15,853 | 6,533 | 0 | 4 | level, side, Play (3 points) + look |
| 3 | 18,679 | 9,359 | 0 | 1 | look again (game not loaded yet) |
| 4 | 20,022 | 10,702 | 0 | 1 | screenshot (board invisible to look) |
| 5 | 21,386 | 12,066 | 1 | 3 | e2-e4 attempt (missed: viewport changed) |
| 6 | 23,582 | 14,262 | 1 | 1 | screenshot again |
| 7 | 24,148 | 14,828 | 2 | 3 | e2-e4 + screenshot |
| 8 | 9,980 | 8,367 | 0 | 0 | compaction summary (extra model call) |
| 9 | 15,536 | 6,216 | 2 | 1 | done |

Fixed part every turn: system 2,838 + tools 6,482 = 9.3K chars. Run: 125.9 s total, startup 2.6 s, model 98.2 s
(Claude thinking), tools 12.3 s, other 12.8 s. Turns to the first move: 7. Images: 3 screenshots (44–59 KB each).

## Findings, ranked by cost

1. **The board is invisible to `look`** (new, I3). Elements drawn as a surface (a board, canvas, map) have no control
   of their own, so `look` lists the page's buttons and not the surface; every move then needs a screenshot.
   Cost: 1 image turn per move (~45 KB), and a turn to find the surface.
2. **No "until it changes"** (S5, S7). `look` right after Play showed the old dialog; a screenshot right after a move
   came before the opponent replied. Cost: 1 extra turn after every action whose effect is asynchronous.
3. **Stale coordinates are sent without warning** (new, C11). The viewport changed size twice in a minute
   (1090×667 → 1366×543 → 856×535); `point` clicked the old x/y on something else. Cost: 2 turns and an image.
4. **`navigate` returns a full accessibility outline** (T3, S1): 5K chars and 8.1 s (6.7 s waiting for the load
   budget), although the glance (10 ms, 1K chars) gives the same in a usable form.
5. **Compaction at ~24K chars** (C7): an unknown model is given a small context window, so Wren stops for a summary
   call, resends the history, and loses detail. Cost: 1 extra model call with 8K chars of history.
6. **The glance repeats an unchanged look** (T3): after a screenshot, 20 lines identical to the last look were sent
   again.
7. **The loop guard counts observations** (new, G1): "same call with the same outcome 3 times" fired on screenshots.
8. **12.8 s of "other"** in a 126 s run: Wren's own time between turns, not tools and not the model.
9. **The direct bridge path is slow** (I2): via `wren-call`, `look` (4 ms inside Wren) took 1.3–7.9 s per call,
   `tabs open` 10–13 s, `read` 56 s on Wikipedia, and the bridge session forgot its tab after about a minute.

What worked: `look` (7–12 ms, dialog in front first, x/y ready), `point` (0.1–0.3 s, says what it hit and whether the
page changed), batching several points in one reply.
