# Security policy

Manual Design loads arbitrary web pages in a headless browser and, in cloud mode, runs that browser on a
server. Problems such as server-side request forgery (reaching private or local addresses), escaping the
egress proxy, script execution inside captured pages, or reading another user's captures are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/sosayessicaSE/manual-design/security/advisories/new).

Include what you found, how to reproduce it, and the impact you think it has. You'll get an answer as soon
as possible, and credit in the fix's release notes if you want it.

## Supported versions

Only the latest `main` is supported for now.
