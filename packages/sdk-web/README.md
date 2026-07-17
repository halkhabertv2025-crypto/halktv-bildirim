# `@pulse/sdk-web`

Framework-independent browser Push SDK for the Pulse platform.

It exports feature detection, permission state, Service Worker registration, existing/new
subscription handling, server reconciliation, topic updates, unsubscribe, and notification-event
tracking. Importing the package never requests notification permission. The application must call
`subscribe()` from an explicit user interaction.

The SDK stores only a random stable installation ID in browser storage. Raw endpoints and Web Push
keys are sent only to the configured API registration endpoint and are never logged. The deployed
Service Worker is `/push-service-worker.js`; it accepts payload versions 1 and 2, validates click
origins, and submits displayed/opened/clicked/dismissed events with signed short-lived event tokens.
