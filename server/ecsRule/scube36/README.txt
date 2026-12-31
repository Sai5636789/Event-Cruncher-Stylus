ECS RULE, trial of 28 Dec 2026. Not calibrated. Replace freely.
Files: scube36.py (the rule), scube36_test.py (checks), example_input.json, engine2_judging_instructions.md.
Run:   python3 scube36.py example_input.json     Test: python3 scube36_test.py

36 ROOMS: each of the six faces has pure, four neighbors, inverse.
QUESTIONS per room (under the hood): "items_per_place": 2, or {"default":1,"Why":2,"Why/inverse":3}.
A room is all or nothing: it loads only when every question still asked is answered.
"weight_placed": {"Why/pure": 1} = "answer weight placed here": not asked, but its weight is in the room.

WHAT TO DRAW: lean_deg toward lean_toward (uneven loading) plus an irregular wobble of wobble_deg.
spin is 0 and state is "Stopped" at the failure point. It stops; it does not fall. warning = 80 percent.
wobble_deg = 1 + 0.25 per empty room + 1.5 per wrong fact (0 when all filled with no wrong facts).
Stopping: strain_percent reaches 100 (wrong answers and lopsidedness against what "severity" 1-5 tolerates;
default 3; inverse rooms brace). Empty rooms alone do not stop it unless they unbalance it.
BEFORE THE SCRIPT AND FIRST SPIN: every face needs at least one room filled by students.
Use "ready_to_generate" and "faces_without_entry". Other empty rooms are allowed and show as wobble.
The rule only reports this; the app must block the button.
REPORT: field "report" holds everything. The app must filter it for the instructor's setting
(off / specific mistakes / hints where to look). Engine #2's "note" per entry is not copied into the report.

Ignore: settings "powered": false selects an older behavior that never stops.
NOT IN THIS CODE: the Semiotic Cube's three Cs as directions, contradiction as a resisted vertical step,
and any dependence on viewpoint. It uses the 36 rooms and opposite face pairs.

REAL-TOP TRIAL, 30 Dec 2026 (separate from the rule above, which is unchanged)
spin_physics.py moves the ECS with spinning-top equations; cases.py holds four examples; video.py draws them.
Run:   python3 video.py        (needs numpy, matplotlib and ffmpeg)
Limits: no friction while it is spinning freely (only the brake and the floor); at the rule's stop a brake drains the spin and the top falls (the floor pushes back with friction; the bottom point cannot skid); very large wobbles are drawn smaller (under 25 degrees).
All constants are uncalibrated trial choices.
Instructor switch: setting "wobble_sensitivity" 1 to 5 (default 3). Use judge() or run() in spin_physics.py.
If you draw with spin_physics.py, it replaces "WHAT TO DRAW" above: no irregular wobble, no lean_toward, and it falls.
It needs the default "powered" rule (it does not run with "powered": false).

LIVE VERSION, 30 Dec 2026
ECS_live_demo.html   open in any web browser: the ECS spinning, with buttons for rooms, mistakes, the wobble dial and strictness.
ecs.js               the same rule and motion for a web page (no libraries). Reacts while running; no restart needed.
   const top = ECS.create(canvas);
   top.update(entries, settings);   // ecs.js judges the entries, or:
   top.show(result);                // feed it the result of scube36.py (from judge() if the dial is used)
show() takes the whole result, default "powered" rule. It reads still_empty, loaded, lean_deg, wobble_deg, spin, stops.
ecs.js takes its room positions from the default settings (pure_distance, neighbor_share).
A change eases in over 0.8 seconds (a screen effect, not physics). When the rule says stop, the top keeps spinning 2 seconds, then brakes and falls. Repairing the problem stands it up again.
If the rule changes in scube36.py, use show() so there is only one copy of the rule in use.
This replaces the run() clip for on-screen use. Still needed: connecting it to the app's own student data and settings screen.
