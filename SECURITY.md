# Security Policy

## Reporting

Do not paste API keys, SSH keys, passwords, server addresses, or other credentials into a public issue. Report security problems privately to the repository maintainer and revoke any exposed credential immediately.

## Keys and configuration

- Never commit an API key such as `sk-...` to this repository.
- Lumen3D-AI stores manually entered model settings only in the browser's `localStorage`.
- Never ship an API key in frontend JavaScript or a static configuration file. A key delivered to a browser is effectively public.
- For a public deployment, use a server-side proxy: browser → your backend → model provider. Keep the key in a server environment variable and enforce authentication, rate limits, daily budgets, request auditing and timeouts.
- If a key ever appears in a public URL, log, screenshot or commit history, revoke and rotate it at the provider immediately. Deleting the file alone is not enough.

## Deployment files

Production deployment scripts, SSH private keys and online-key switch tools are intentionally not part of this open-source repository. Keep deployment automation in a separate private operations repository with restricted access.

## AI tool boundary

The Lumen3D-AI model can only use local scene tools:

- read the current scene
- query component parameters
- add, update, remove or clear components
- trace the current scene

It has no tool for reading project source files or executing system commands. Third-party model providers have their own privacy and data-processing terms; do not put sensitive information into scenes or prompts.

## Dependencies

Third-party notices are in each application's `THIRD_PARTY_NOTICES.md`. Run `npm audit` and review dependency updates before release.
