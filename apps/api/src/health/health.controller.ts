import { Controller, Get } from '@nestjs/common';
import { Public } from '../identity/decorators';
import { DatabaseService } from '../database/database.service';

export interface HealthReport {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  time: string;
  timezone: string;
}

@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async check(): Promise<HealthReport> {
    const dbUp = await this.db.ping();
    return {
      status: dbUp ? 'ok' : 'degraded',
      database: dbUp ? 'up' : 'down',
      time: new Date().toISOString(),
      timezone: 'Africa/Dakar',
    };
  }
}
