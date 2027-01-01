# ME6: old files and pages go by themselves

Asked for by the owner on 2027-01-01.

1. Workspace volumes of runs that ended more than `keepDays` (7) ago are removed when the host opens, as before, and once a day while it is open.
2. Mini app pages are deleted 30 days after they were sent, when the host opens and once a day. Their button then says that the page is gone. Pages that were
   sent before the time was stored count as sent on 2027-01-01, the day mini apps began.

3. Images in the sessions of a run (a third of the database on 2027-01-01, nearly all screenshots) are replaced by a short text 14 days after the run
   ended, when the host opens and once a day. All texts, results and costs stay. While a continued
   session or a branch of the run is in use, and 14 days after it ended, the images it reads from the run stay. One that begins after the removal has the text.

SQLite uses the freed space again, but its file gets smaller only with `VACUUM`, which needs the host to be stopped.

Not part of this: runs and sessions, which stay (owner decision).
