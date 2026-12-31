# Put one veteran's record back

Repairs one veteran's damaged work from a backup and leaves every other record alone.

**Status: rehearsed December 30, 2026.** Compare, repair and undo passed in the test region. Compare
and repair passed on the live site's Date Test record: the lost text came back exactly, newer work
stayed, and the other 14 records didn't change. Not yet tried on the live site: undo and `--whole-record`.

## Before you start

- Ask the veteran to close Career Compass on every device. An open page can save the damaged version over the repair.
- Take a fresh manual copy of production.
- In Atlas, create a project named restore-rehearsal and a Flex cluster in it. Atlas fills in the name Cluster0. Change it to RestoreTest, so it can't be confused with the live site's cluster.
- Restore the daily backup into RestoreTest. Never choose Cluster0 as the target.
- In that temporary project, add a database user that can only read any database and expires in 6 hours. Allow only your own network address. Atlas may also create an admin user for you. Delete it.
- Save the backup's address in your password manager, in full and on one line:
  `mongodb+srv://USER:PASSWORD@restoretest.XXXXXXX.mongodb.net/`
- Pick a quiet time.

## Repair

Run these from the project folder. With `--production`, the tool reads the live site's address from
your .env file. It asks only for the backup's address and hides it as you paste. Press Return on the
command, wait for the question, then paste. Never paste an address at the `%` prompt, because the
Terminal saves what you type there.

If the tool says STOPPED, read the reason and try again. A connection gives up after 40 seconds.

1. Compare. This changes nothing. It shows lengths, never the veteran's text.
   `npm run restore:veteran -- compare --production --veteran RECORD-NAME`
2. Repair only the sections you choose, using the code from step 1.
   `npm run restore:veteran -- repair --production --veteran RECORD-NAME --sections jobs,story --code CODE`
3. Ask the veteran or their mentor to check the page.

If the repair was a mistake, undo it with the file it named:
`npm run restore:veteran -- undo --production --copy FILE`

## Afterward

- Delete the temporary cluster, then its project. Check the project name first. They hold real veterans' data.
- Delete the saved copy in `~/career-compass-repairs`. It holds the veteran's text and PIN.

## What it never changes

The PIN and its lockout count, name, email, branch, assigned mentor and weekly check-in settings.
If a record is gone entirely, `--whole-record` puts all of it back, including the old PIN.

## Rehearse in the test region

`npm run restore:rehearse -- copy`, then `damage`. Run compare and repair without `--production`,
then `check-repaired`, `undo`, `check-undone` and `clean-up`. Don't rehearse while a deep test is
running, because both use Maya Chen.
