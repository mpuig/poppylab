# Where Poppy fits in healthcare

“Book a dermatology visit next week and share my recent blood test.” Healthcare organisations face a strict boundary: patients want help with scheduling and preparation, but clinical records carry legal and ethical duties that cannot be handed to an arbitrary assistant. Personal Agent Protocol (Poppy) lets a clinic support logistics through an agent while keeping sensitive medical data inside its own clinical channels.

## Separating scheduling from clinical records

A patient often needs two things at once: an appointment slot and a way for the doctor to see a recent test result. A clinic does not have to route medical documents through a personal agent to make booking easier.

![A patient asks to book a dermatology appointment next week and share recent blood test results. In a Poppy session, the clinic checks slots and books Tuesday at 10:00, returning a link to its private patient portal. The patient uploads the clinical report directly in the clinic’s portal so sensitive results never pass through the agent.](../../apps/playground/public/learn-media/diagrams/healthcare-visit.svg "The agent handles appointment scheduling, while sensitive clinical records stay in the clinic’s own portal.")

Separating the two steps lets the clinic offer convenient booking without expanding who sees clinical data.

## What a healthcare provider gains and gives up

Supporting personal agents for scheduling, reminders and preparation instructions can reduce phone queues and missed appointments. At the same time, healthcare providers operate under strict privacy laws and clinical safety duties: exposing too much to an unvetted agent creates legal and patient-safety risk.

Because Poppy separates discovery, agent admission, customer sign-in and permissions, a clinic can start with administrative tasks only and [refuse access to clinical records](for-businesses.md) unless strict technical and regulatory conditions are met.

## Drawing the line by data sensitivity

A hospital, clinic or insurer can decide which services an agent may touch and which stay strictly on clinical systems.

| Patient request                            | What the provider could offer                                                | What stays with the provider                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| “Which clinic has an appointment Tuesday?” | Public clinic hours, locations and specialty availability.                   | Practitioner schedules and triage rules.                            |
| “Move my Thursday follow-up to Friday.”    | Appointment rescheduling after patient sign-in, with cancellation terms.     | Clinical priority rules and confirmation of the new slot.           |
| “What do I need to do before the scan?”    | Standard preparation instructions for a booked procedure.                    | Patient-specific clinical advice and medical review.                |
| “Read my biopsy results.”                  | Excluded from agent interfaces; redirect to the patient portal or clinician. | Clinical disclosure, privacy compliance and medical record custody. |

When an organisation does choose to share structured health data with authorized applications, standards such as **HL7 FHIR with SMART on FHIR** already build on OAuth. A provider can expose selected FHIR scopes through a [domain extension](extensions/README.md) only to agents it has reviewed and admitted.

## Privacy in conversations and excluded tasks

Even in a [direct conversation](https://personalagentprotocol.org/docs/1.0/spec#direct-conversations) where the patient writes for herself, the personal agent relays the messages. Any message containing diagnoses, prescriptions or test results that must remain confidential from the agent needs a separate provider-controlled portal or phone call.

Tasks that a clinic refuses to offer through agents, such as viewing sensitive lab results, requesting controlled prescriptions or discussing symptoms, should be [published as excluded tasks](https://personalagentprotocol.org/docs/1.0/spec#excluded-tasks) with a link to the official portal or triage line. That stops agents from probing for workarounds and avoids unwanted feedback reports.

Urgent symptoms and proxy access require the same care. A patient asking an agent to book an appointment for chest pain or a high fever needs immediate clinical triage, not the next routine slot. Likewise, a parent booking for a child or a carer managing an elderly relative’s visits follows the clinic’s verified proxy rules rather than an informal request from an agent.

## A pilot on appointments and preparation

A clinic can pilot Poppy with public clinic information and appointment rescheduling for non-urgent visits, keeping all medical records and clinical messaging out of scope.

Verify that every rescheduled slot requires the patient’s explicit approval when cancellation fees or preparation rules change, and track missed appointments and front-desk call volume against a control period.

## What Poppy Lab demonstrates

Poppy Lab does not include a fictional clinic or hospital. The scheduling flow above illustrates how a healthcare provider could combine scoped APIs, [Approvals with Operations](operations.md) and excluded tasks to protect clinical boundaries. [Signing in](sign-in.md) explains how the provider keeps authentication and consent on its own pages.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): agent admission, permissions and reusing existing systems.
- [Domain extensions](extensions/README.md): how OAuth-based standards such as SMART on FHIR can ride on Poppy.
- [Signing in](sign-in.md): Direct and Device Sign-In on the provider’s own pages.
- [Build a Company](build-a-company.md): implementation milestones and validation.
