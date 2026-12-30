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
