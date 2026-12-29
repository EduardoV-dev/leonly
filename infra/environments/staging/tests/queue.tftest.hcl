mock_provider "aws" {}

override_resource {
  target          = aws_sqs_queue.images
  override_during = plan
  values = {
    arn = "arn:aws:sqs:us-east-1:123456789012:source"
  }
}

override_resource {
  target          = aws_sqs_queue.image_dead_letter
  override_during = plan
  values = {
    arn = "arn:aws:sqs:us-east-1:123456789012:dead-letter"
    url = "https://sqs.us-east-1.amazonaws.com/123456789012/dead-letter"
  }
}

run "image_queue_redrives_only_to_its_dedicated_dlq" {
  command = plan

  assert {
    condition     = jsondecode(aws_sqs_queue.images.redrive_policy).deadLetterTargetArn == aws_sqs_queue.image_dead_letter.arn
    error_message = "The image queue must redrive to its own DLQ."
  }

  assert {
    condition = (
      aws_sqs_queue_redrive_allow_policy.image_dead_letter.queue_url == aws_sqs_queue.image_dead_letter.url &&
      jsondecode(aws_sqs_queue_redrive_allow_policy.image_dead_letter.redrive_allow_policy).redrivePermission == "byQueue" &&
      jsondecode(aws_sqs_queue_redrive_allow_policy.image_dead_letter.redrive_allow_policy).sourceQueueArns == [aws_sqs_queue.images.arn]
    )
    error_message = "The DLQ must accept redrive only from the image queue."
  }

  assert {
    condition     = aws_sqs_queue.image_dead_letter.message_retention_seconds > aws_sqs_queue.images.message_retention_seconds
    error_message = "The DLQ must retain failed jobs longer than the source queue."
  }
}
