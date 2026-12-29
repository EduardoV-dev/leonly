## Why

Staging can publish container images but has no image-processing queue. The queue and its dead-letter queue can be deployed independently of the Lambdas and their runtime credentials.

## What Changes

- Declare both staging queues and their redrive settings in the existing staging Terraform root.
- Give the staging infrastructure role narrowly scoped permissions to manage those queues.
- Document the bootstrap policy update and how to verify the first and second staging plans.

## Capabilities

### New Capabilities

- `staging-image-queues`: Terraform-managed staging image queue and dead-letter queue.

### Modified Capabilities

None.

## Impact

The staging infrastructure workflow deploys this slice after the operator applies the bootstrap IAM change. It needs no new workflow inputs, images, or runtime secrets. Lambda, API Gateway, and Floci are outside this slice.
