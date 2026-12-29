mock_provider "aws" {
  override_during = plan

  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }
}

run "infrastructure_role_can_manage_only_staging_image_queues" {
  command = plan

  assert {
    condition     = aws_iam_role_policy.staging_sqs.role == aws_iam_role.deploy["infra"].name
    error_message = "Only the staging infrastructure role should receive the queue management policy."
  }

  assert {
    condition = toset(jsondecode(aws_iam_role_policy.staging_sqs.policy).Statement[0].Resource) == toset([
      "arn:aws:sqs:us-east-1:123456789012:leonly-staging-images",
      "arn:aws:sqs:us-east-1:123456789012:leonly-staging-images-dlq"
    ])
    error_message = "The queue management policy must be scoped to the two exact staging queue ARNs."
  }

  assert {
    condition = alltrue([
      for action in jsondecode(aws_iam_role_policy.staging_sqs.policy).Statement[0].Action :
      !can(regex("[*?]|Message|DeleteQueue|PurgeQueue", action))
    ])
    error_message = "The queue management policy must not grant message access, deletion, or purge."
  }
}
