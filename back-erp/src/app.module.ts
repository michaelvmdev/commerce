import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from './config/app-config';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { FilesModule } from './modules/files/files.module';
import { HealthModule } from './modules/health/health.module';
import { IamModule } from './modules/iam/iam.module';
import { ImportsModule } from './modules/imports/imports.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { SalesModule } from './modules/sales/sales.module';
import { BillingModule } from './modules/billing/billing.module';
import { RetentionModule } from './modules/retention/retention.module';
import { ComplaintsModule } from './modules/complaints/complaints.module';
import { ReceivablesModule } from './modules/receivables/receivables.module';
import { MarketplacesModule } from './modules/marketplaces/marketplaces.module';
import { PosModule } from './modules/pos/pos.module';
import { CustomsModule } from './modules/customs/customs.module';
import { ReturnsModule } from './modules/returns/returns.module';
import { SettingsModule } from './modules/settings/settings.module';
import { IntegrationModule } from './modules/integration/integration.module';
import { ProductsModule } from './modules/products/products.module';
import { PayablesModule } from './modules/payables/payables.module';
import { PurchasingModule } from './modules/purchasing/purchasing.module';
import { ReportsModule } from './modules/reports/reports.module';
import { TreasuryModule } from './modules/treasury/treasury.module';
import { loggerParams } from './shared/infrastructure/http/logger.config';
import { RateLimitModule } from './shared/infrastructure/rate-limit/rate-limit.module';
import { SharedModule } from './shared/shared.module';

@Module({
  imports: [
    SharedModule,
    RateLimitModule,
    LoggerModule.forRootAsync({ inject: [AppConfig], useFactory: loggerParams }),
    HealthModule,
    IamModule,
    SettingsModule,
    ApprovalsModule,
    ProductsModule,
    ImportsModule,
    InventoryModule,
    SalesModule,
    BillingModule,
    ReturnsModule,
    PurchasingModule,
    PayablesModule,
    TreasuryModule,
    ReportsModule,
    AccountingModule,
    ReceivablesModule,
    MarketplacesModule,
    PosModule,
    CustomsModule,
    ComplaintsModule,
    AlertsModule,
    IntegrationModule,
    RetentionModule,
    FilesModule,
  ],
})
export class AppModule {}
