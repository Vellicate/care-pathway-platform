# Telling the form what "Yes" means: the polarity line

**Who this is for:** pathway authors. **Why it matters:** a Yes/No question must never be ambiguous on the screen. "CRT<2 secs: Yes" can mean the normal finding, while "GCS < 13: Yes" means an abnormal one. The importer cannot work out which, so you say it, in one line, and the form then shows **Normal** or **Abnormal** next to the answer.

## What to write

Directly after each Yes/No question, write one line that starts with **Yes means normal:** or **Yes means abnormal:** and then says what it means in plain words.

| Example | What it tells the form |
|---|---|
| `Yes means normal: capillary refill time under 2 seconds` | A Yes is the normal finding |
| `Yes means abnormal: a seizure within the last week` | A Yes is the abnormal finding |
| `Yes means capillary refill time under 2 seconds (normal)` | Also read: the word at the end, in brackets |

Rules:
- One line for each Yes/No question, directly after it (a line directly before the question is also read).
- Say **normal** or **abnormal**. A line that only says what Yes means ("Yes means the pulse is regular") is read, but the importer warns that the form cannot show Normal or Abnormal.
- Do not write advice in the line. It says what Yes **means**, not what to do.

## What the importer tells you

| You will see | What it means | What to do |
|---|---|---|
| **Blocker:** a question declared as "Yes means normal" whose Yes option gives advice | A normal answer should not carry advice; advice belongs on the abnormal answer | Correct the document and upload the ZIP again. Either reword the question so that Yes is the abnormal finding (and say so in the line), or move the advice to the abnormal answer. Which is right is for the clinical owner's team |
| **Warning:** the line does not say normal or abnormal | The form could not show Normal or Abnormal | Start the line with "Yes means normal:" or "Yes means abnormal:" |
| **Warning:** a polarity line beside no Yes/No question | The line describes nothing | Move it directly after the question it describes |
| "N Yes/No questions with no declaration" | Those questions have no line yet | Add one line beside each |

A blocker cannot be decided on the review screen: correct the document and upload the ZIP again.

## Old documents

The existing documents have no polarity lines yet (810 Yes/No questions in the pathway documents of 19 November). Adding them is part of moving each document onto the template. As a stop-gap, the package's `manifest.json` can carry the same facts in a `polarity` list; if a document's line and the manifest disagree, the import is blocked until they agree.

A small synthetic ZIP, `Polarity_line_demo.zip`, shows each case on the review screen.
