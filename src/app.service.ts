import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getHealth() {
    return {
      name: 'my_calendar_api',
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }
}
