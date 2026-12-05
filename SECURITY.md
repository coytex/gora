# Security policy

## Supported versions

Security fixes go to the latest release and to the `main` branch. While the project is pre-1.0 (`0.x`), older
releases are not patched: please upgrade.

| Version | Supported |
|---|---|
| latest `0.x` release | yes |
| older `0.x` releases | no |

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

1. Use GitHub **private vulnerability reporting**: the "Report a vulnerability" button on the Security tab of this
   repository; or
2. email **partners@dopnex.com**.

Include what you found, the version or commit, steps to reproduce, and the impact you see. Please do not include real
credentials or other people's personal data in the report.

What to expect:

- acknowledgement within 3 working days;
- an initial assessment within 10 working days;
- a fix or mitigation plan, and a coordinated disclosure date, agreed with you (we aim for 90 days at most);
- credit in the advisory and CHANGELOG if you want it.

## Scope

In scope: this repository's code, the official container image and release artifacts, and the pairing, token and
vault code paths. Out of scope: vulnerabilities in third-party agents or model providers that Gora connects
to (report those upstream), findings that need a machine already compromised, and denial of service by an
authenticated owner of the server.

## Self-hosting notes

Gora is designed to run on your own hardware. You are responsible for your server: keep it updated,
expose only the ports you need, and keep API keys and tokens in a secret store, not in the repository.
