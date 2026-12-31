# M7n: report

- 28 new settings, 51 in all; every default is the value the code had.
- Checked: `pnpm check`; the served CRM app with a dead Twenty address: changed the research interval (60 s to 10 s) while it ran, refused wrong
  values, the map follows `harvest.cities`; the outreach decisions and peak hours by hand. 23 examples exit 0; not run: 05, 07, 10, 11, 19, 20.
- Not checked: a real harvest with the changed prompt and tools, real Twenty, Docker.

Review (1 major, 5 minor):

- Fixed: a square tool could close the same square id of another city after `harvest.cities` changed; the tools now name the city.
- Fixed: agents could get more than six harvests a day by switching between 4 and 6 hours; they may set 4, 8 or 12.
- Fixed: a dense square could not be finished after its keyword left the lists; the CRM row could name the model of before a change.
- Documented: outreach limits decide what is written next, and a message already written still goes out; raising `outreach.max-forms` can send a form
  to a lead on the day of an email.
