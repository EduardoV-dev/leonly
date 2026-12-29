# Design

## Context

The staging root and its OIDC deployment role already provision ECR. A separate operator-owned Terraform root manages that role's permissions.

## Goals / Non-Goals

**Goals:** Apply the queue slice through the existing staging workflow without additional inputs. Expose the source queue URL for the API and ARN for worker wiring.

**Non-Goals:** Provision runtime identities, Lambdas, or event source mappings in this slice.

## Decisions

- Declare the queues directly in the staging root, matching the ownership split with Floci. Introduce a module only when another real environment needs it.
- Use a 720-second source visibility timeout to match six times the planned 120-second worker timeout. Redrive after five receives. Keep source messages for four days and dead-letter messages for fourteen because a standard SQS message's original enqueue timestamp is retained on redrive.
- Use a separate redrive allow policy so the source can reference the DLQ while the allow policy references the source. Keep the queue names fixed and scope the infrastructure role to their exact ARNs. Do not grant purge, delete, or message access.

## Risks / Trade-offs

- An outdated deployment role cannot apply the queue plan. Apply the bootstrap policy before merging the queue change to `staging`.
- Deleting a queue loses pending work. Protect both queues from Terraform destruction and keep ECR and queue provisioning within the existing non-destructive apply.

## Migration Plan

Apply the reviewed bootstrap IAM plan, then merge to `staging`. Check both queue attributes and rerun the staging plan to confirm no drift. If the slice must be paused after deployment, retain the queues in state and leave publishers and consumers unwired.
