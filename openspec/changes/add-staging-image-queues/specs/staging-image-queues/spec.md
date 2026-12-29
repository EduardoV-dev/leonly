# Staging image queues

## Purpose

Provide durable staging storage for image-processing jobs and retain failed jobs for investigation.

## ADDED Requirements

### Requirement: Staging image queue provisioning
The staging deployment SHALL provision a standard image-processing queue and its dedicated dead-letter queue with SQS-managed encryption and destruction protection, without requiring application images or secrets.

#### Scenario: Queue-only staging deployment
- **WHEN** the staging infrastructure workflow applies the queue configuration with the updated deployment role
- **THEN** both queues and their redrive settings are available, with no worker attached
- **AND** the staging Terraform outputs expose the source URL and ARN and the dead-letter queue URL

### Requirement: Retention and redrive
The source queue SHALL redrive a message after five unsuccessful receives. The dead-letter queue SHALL accept redrive only from the staging image queue and retain messages longer than the source queue.

#### Scenario: Queue settings after deployment
- **WHEN** an operator inspects the deployed queue attributes
- **THEN** the source reports a 720-second visibility timeout and four-day retention
- **AND** the dead-letter queue reports fourteen-day retention and allows only the source queue ARN
