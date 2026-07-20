# Secret rotation

Secrets are independent, read-only mounted files. Rotate one class at a time,
restart only its consumers, verify readiness, and retain the prior version for a
short documented rollback window. Never log or commit the value.

| Secret                       | Consumers                            | Rotation note / loss impact                                                   |
| ---------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| PostgreSQL/Redis credentials | API, worker, migration, data service | Coordinate server credential and URL files                                    |
| JWT private/public key       | API                                  | Publish new `kid`; retain old public key through token lifetime               |
| Password pepper              | API                                  | Loss prevents existing password verification; staged rehash strategy required |
| Refresh-token HMAC           | API                                  | Loss invalidates all refresh sessions                                         |
| MFA encryption key           | API                                  | Loss makes enrolled TOTP secrets unreadable; users must re-enroll             |
| MFA recovery HMAC            | API                                  | Loss invalidates existing recovery codes                                      |
| API-key HMAC                 | API                                  | Loss invalidates existing API keys                                            |
| Subscription encryption key  | API, worker                          | Loss makes stored mobile tokens unreadable; devices must re-register          |
| Notification-event HMAC      | API, worker                          | Loss invalidates outstanding event tokens                                     |
| Firebase credential          | worker                               | Replace reference and restart workers; database stores reference only         |
| VAPID private key            | worker                               | Loss can invalidate Web Push subscriptions; preserve securely                 |

The environment file contains only references and public metadata. Production
and staging must use separate directories, keys, provider projects, and public
VAPID keys. Validate permissions and run readiness before deleting an old key.
