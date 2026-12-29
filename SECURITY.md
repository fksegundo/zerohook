# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| latest (`1.x`) | :white_check_mark: |
| older releases | :x: |

## Reporting a Vulnerability

If you discover a security vulnerability in ZeroHook:

1. **Do not** open a public GitHub Issue for sensitive vulnerabilities.
2. Use GitHub's **Private Vulnerability Reporting** (Security Advisories) in this repository, or contact the maintainer directly via GitHub.
3. Include a clear description of the issue, steps to reproduce, and potential impact.

## Security Considerations

- ZeroHook is designed as a zero-storage real-time webhook inspector; payloads are not persisted to disk.
- When self-hosting, ensure your deployment is properly isolated and avoid exposing sensitive webhook endpoints without appropriate access controls.
- Official Docker images and releases are built transparently by GitHub Actions.
