import { Module } from '@nestjs/common';
import {
  DeviceController,
  ProviderController,
  ProviderOperationsController,
  SdkController,
  SubscriptionController,
} from './provider.controller.js';
import { DeviceService, NotificationEventService, ProviderService } from './provider.service.js';

@Module({
  controllers: [
    DeviceController,
    SubscriptionController,
    SdkController,
    ProviderController,
    ProviderOperationsController,
  ],
  providers: [DeviceService, ProviderService, NotificationEventService],
})
// Nest modules are declarative metadata containers by design.
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class ProviderModule {}
