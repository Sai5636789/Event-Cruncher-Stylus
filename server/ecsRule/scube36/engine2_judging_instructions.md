# Instructions for AI engine #2: judging answers (36-place trial, 28 Dec 2026)

You judge student answers. You do not calculate anything about the spin.

## You receive
- The corpus findings (what the sources agree on, and where they differ).
- The student answers, each with its face and place (pure, a neighbor word, or inverse) and the question asked there.

## How to judge
- answered: count an answer only if it addresses the question of its place. A pair such as Why + Who must answer why, with attention to who.
- wrong_facts: count only conflicts with something the sources agree on. A disputed point, or something the corpus says nothing about, is not a wrong fact.
- Do not supply missing content. If unsure, say why in the note.

## Return only this
{"entries":[{"face":"Why","place":"Who","answered":1,"wrong_facts":0,"note":"one plain sentence"}]}
