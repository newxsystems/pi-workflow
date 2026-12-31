# M7n: more of the CRM's fixed values become settings

Asked for by the owner on 2027-01-01, after M7m. Every default is the value the code had, so a deploy changes nothing. No tests, no commit.

1. **Outreach rules** (people only): the days between forms, from a form to an email, between emails and before a second contact; the most forms per
   lead and messages per person.
2. **Forms** (people only): the subject line, the company name, the time zone of the quiet hours.
3. **Harvest**: hours between runs (agents: 4, 8 or 12, so never more leads a day than now); for people: minutes it stops before the next run, the three
   keyword lists, the business categories, and which cities to work, in order. The geometry of the cities stays in `cities-ca.json`.
   The harvester gets its keywords from `harvest_city`, not from its prompt. The tools for a square name its city, as the list can change during a run. One harvest at a time stays fixed: two would work the same square.
4. **Turn and time limits** of research, writing, forms and the supervisor, and the harvester's turns; a harvest's time is the time until the next run.
   A workflow reads its time limit in a step (I4). Agents get bounds, but not for the supervisor's own.
5. **Model limits**: the peak hours (people), and the minutes between checks of a limited model.
6. **Schedules**: how often research, writing and forms look for work, in milliseconds as the core takes them. Writing and forms are for people.

Not part of it: sender details, the auto-approver, Twenty's rate, Google Maps pacing, containers, research stages.
