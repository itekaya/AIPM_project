# Prompts

One module per prompt in this folder (`prompts/<id>.js`, default export). See `plan/architecture.md` §6.1.

| id | version | role | feature | used by |
|---|---|---|---|---|
| tutor | 1 | tutor | tutor | tutor.js runTurn |

Rule: bump `version` whenever you change a prompt's text or validate(); add a row for every new prompt.
