import { Module } from '@nestjs/common';
import { NotificationController } from './notification.controller.js';
import { NotificationService } from './notification.service.js';
import { OperationsController } from './operations.controller.js';
import { OperationsService } from './operations.service.js';

@Module({
  controllers: [NotificationController, OperationsController],
  providers: [NotificationService, OperationsService],
})
// Nest modules are declarative metadata containers by design.
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class NotificationModule {}
