---
title: Call states and events
description: Every call state and every event the phone reports.
---

## States

| State | Meaning |
|---|---|
| `queued` | Created; the phone is starting the call. |
| `dialing` | Outgoing call is connecting. |
| `ringing` | Incoming call is ringing on the phone. |
| `active` | Connected. Audio flows. |
| `held` | On hold. |
| `disconnecting` | Android is ending the call. |
| `ended` | Finished normally (either side hung up). |
| `rejected` | Incoming call declined. |
| `failed` | The phone reported a call failure. |

`ended`, `rejected` and `failed` are final. A call that has been `active` has `answeredAt`; a
finished call has `endedAt`.

```text
outgoing:  queued → dialing → active ⇄ held → ended
                           ↘ ended / failed        (no answer, busy, error)
incoming:  ringing → active ⇄ held → ended
                   ↘ rejected / ended              (declined, caller gave up)
```

## Events

Sent as webhooks and listed by `GET /v1/calls/{id}/events`.

| Event | State after | When |
|---|---|---|
| `call.new` | `queued` | The phone created the call. |
| `call.connecting`, `call.select_phone_account`, `call.dialing`, `call.pulling` | `dialing` | Outgoing call in progress. |
| `call.ringing`, `call.simulated_ringing` | `ringing` | Incoming call ringing. |
| `call.active` | `active` | Answered. |
| `call.audio_processing` | `active` | Answered and routed to the gateway (phone silent). |
| `call.holding` | `held` | Put on hold. |
| `call.disconnecting` | `disconnecting` | Android is ending the call. |
| `call.disconnected` | `ended` | Call ended. `payload.disconnectCause` has Android's cause code. |
| `call.rejected` | `rejected` | Incoming call declined. |
| `call.failed` | `failed` | The phone reported a call failure, for example a rejected dial request. |

The event history also records command acknowledgements, completions and failures.
A `command.failed` entry includes the command ID, action and reason. The call keeps its last reported state.

Each event's `payload` usually carries `number`, `direction` and `state` as the phone sees them.
