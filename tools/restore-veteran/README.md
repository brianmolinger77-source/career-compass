# Put one veteran's record back

Repairs one veteran's damaged work from a backup and leaves every other record alone.

**Status: rehearsal still to come.** Until it passes, use this on made-up data only.

## Before you start

- Ask the veteran to close Career Compass on every device. An open page can save the damaged version over the repair.
- Take a fresh manual copy of production.
- In Atlas, restore the daily backup into a temporary cluster in its own project. Never choose Cluster0 as the target.
- In that temporary project, add a database user that can only read, and allow your own network address.
- Pick a quiet time.

## Repair

Run these from the project folder. The tool asks for the database addresses and hides them as you paste.

1. Compare. This changes nothing. It shows lengths, never the veteran's text.
   `npm run restore:veteran -- compare --production --veteran RECORD-NAME`
2. Repair only the sections you choose, using the code from step 1.
   `npm run restore:veteran -- repair --production --veteran RECORD-NAME --sections jobs,story --code CODE`
3. Ask the veteran or their mentor to check the page.

If the repair was a mistake, undo it with the file it named:
`npm run restore:veteran -- undo --production --copy FILE`

## Afterward

- Delete the temporary cluster and its project. They hold real veterans' data.
- Delete the saved copy in `~/career-compass-repairs`. It holds the veteran's text and PIN.

## What it never changes

The PIN and its lockout count, name, email, branch, assigned mentor and weekly check-in settings.
If a record is gone entirely, `--whole-record` puts all of it back, including the old PIN.

## Rehearse in the test region

`npm run restore:rehearse -- copy`, then `damage`. Run compare and repair without `--production`,
then `check-repaired`, `undo`, `check-undone` and `clean-up`. Don't rehearse while a deep test is
running, because both use Maya Chen.
