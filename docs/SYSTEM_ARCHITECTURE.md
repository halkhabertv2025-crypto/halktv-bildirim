# SYSTEM_ARCHITECTURE.md

Version: 1.0
Project: Pulse Notification Platform
Status: Draft
Author: OpenAI + HalkTV
Target: Production Ready

---

# 1. Vision

Pulse is an open-source, enterprise-grade Push Notification Platform designed for
news organizations, broadcasters, media companies, publishers and enterprises.

The platform provides a scalable alternative to OneSignal.

Main goals

✓ Self Hosted

✓ High Performance

✓ Horizontal Scaling

✓ Secure by Design

✓ API First

✓ AI Friendly

✓ Docker Native

✓ Kubernetes Ready

---

# 2. Goals

The platform must support

- Web Push
- Android Push
- iOS Push
- Firebase Cloud Messaging
- VAPID Web Push
- Scheduled Notifications
- Topic Notifications
- Segments
- Analytics
- Roles
- Audit Logs

Target

500.000 active devices

First Release

250.000+

Production Goal

5.000.000+

---

# 3. Non Goals

The first version DOES NOT include

Email

SMS

WhatsApp

Slack

CRM

Journey Builder

Marketing Automation

Customer Data Platform

These features may become plugins later.

---

# 4. High Level Architecture

                        +--------------------+
                        |    Admin Panel     |
                        +---------+----------+
                                  |
                                  |
                        HTTPS REST API
                                  |
                                  |
                        +---------v----------+
                        |      API Server    |
                        +---------+----------+
                                  |
            +---------------------+----------------------+
            |                     |                      |
            |                     |                      |
     Notification Service   Device Service     Auth Service
            |                     |                      |
            +----------+----------+----------------------+
                       |
                    Redis Queue
                       |
          +------------+------------+
          |                         |
          |                         |
     Worker 1                  Worker N
          |                         |
          +------------+------------+
                       |
          Firebase / Web Push Gateway
                       |
          +------------+------------+
          |                         |
     Android                   Web Browser
          |
        iOS

---

# 5. Services

## API

Responsibilities

Authentication

CRUD

Dashboard

Notification API

Analytics API

Rate Limiting

Validation

Logging

---

## Worker

Responsibilities

Push Delivery

Retry

Dead Letter Queue

Logging

Metrics

---

## Queue

BullMQ

Redis

Priority Queue

Retry Queue

Delayed Queue

Dead Queue

---

## Database

PostgreSQL

Read Optimized

Indexed

Partition Ready

---

## Cache

Redis

Sessions

Statistics

Rate Limiter

Token Cache

---

# 6. Technology Stack

Frontend

Next.js 15

React 19

TypeScript

TailwindCSS

shadcn/ui

TanStack Query

React Hook Form

Backend

NestJS

Fastify

Prisma ORM

BullMQ

Redis

Firebase Admin SDK

web-push

Validation

Zod

class-validator

Database

PostgreSQL

Infrastructure

Docker

Docker Compose

Traefik

Cloudflare

GitHub Actions

---

# 7. Folder Structure

/apps

admin

api

worker

/packages

ui

config

shared

sdk

/database

prisma

migrations

/docs

architecture

api

database

deployment

/scripts

Docker

CI

Build

---

# 8. Security Principles

Everything is denied by default.

Every endpoint requires authentication.

JWT expires in 15 minutes.

Refresh Token rotation is mandatory.

Admin accounts require MFA.

API keys are hashed.

Firebase credentials are never committed.

Every action is logged.

Every notification is auditable.

---

# 9. Scalability

All services are stateless.

Workers scale horizontally.

API scales horizontally.

Redis supports clustering.

Database supports read replicas.

Storage is external.

---

# 10. Queue Strategy

High

Breaking News

Priority = 100

Normal

Priority = 50

Scheduled

Priority = 20

Background

Priority = 10

Workers always process higher priority first.

---

# 11. Notification Flow

Editor

↓

Dashboard

↓

API

↓

Validation

↓

Authorization

↓

Database

↓

Queue

↓

Worker

↓

Firebase

↓

Google

↓

User Device

---

# 12. Error Strategy

Retry

3 Times

↓

Exponential Backoff

↓

Dead Letter Queue

↓

Alert

---

# 13. Logging

Every request

Every login

Every notification

Every API error

Every worker error

Every retry

Every token removal

must be logged.

---

# 14. Monitoring

Prometheus

Grafana

Health Checks

Redis Metrics

Queue Metrics

Worker Metrics

FCM Metrics

API Metrics

---

# 15. Disaster Recovery

Daily Database Backup

Redis Snapshot

Encrypted Backups

Restore Tested Monthly

---

# 16. Coding Standards

SOLID

Clean Architecture

Repository Pattern

Dependency Injection

100% TypeScript

ESLint

Prettier

No "any"

No duplicated code

Test Driven

---

# 17. Performance Targets

Dashboard

<200ms

API

<100ms

Notification Creation

<150ms

250.000 Push Delivery

<10 seconds

---

# 18. Future Modules

Multi Tenant

Plugin System

Email

SMS

Webhook

AI Assistant

Analytics V2

Live Dashboard

---

END OF DOCUMENT
