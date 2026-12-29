# Tasks

## 1. Staging queues

- [x] 1.1 Declare the queues, redrive settings, and outputs; verify them with Terraform validation and a mocked plan.
- [x] 1.2 Scope the bootstrap role to the two queues; verify the bootstrap root and the planned IAM statement.
- [x] 1.3 Document the bootstrap-before-merge sequence and the post-deploy queue checks in the staging runbook.
- [ ] 1.4 Verify the live AWS attributes after the staging workflow applies and confirm a second plan is a no-op.
