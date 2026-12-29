locals {
  image_queue_name                    = "leonly-staging-images"
  image_queue_visibility_seconds      = 12 * 60 # Six times the planned worker timeout of 120 seconds.
  image_queue_max_receives            = 5
  image_queue_retention_seconds       = 4 * 24 * 60 * 60
  image_dead_letter_retention_seconds = 14 * 24 * 60 * 60
}

resource "aws_sqs_queue" "image_dead_letter" {
  name                      = "${local.image_queue_name}-dlq"
  message_retention_seconds = local.image_dead_letter_retention_seconds
  sqs_managed_sse_enabled   = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_sqs_queue" "images" {
  name                       = local.image_queue_name
  visibility_timeout_seconds = local.image_queue_visibility_seconds
  message_retention_seconds  = local.image_queue_retention_seconds
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.image_dead_letter.arn
    maxReceiveCount     = local.image_queue_max_receives
  })

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_sqs_queue_redrive_allow_policy" "image_dead_letter" {
  queue_url = aws_sqs_queue.image_dead_letter.url

  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.images.arn]
  })
}
