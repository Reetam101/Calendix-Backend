import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import type { AuthUser } from '../common/interfaces/auth-user.interface';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { EventsService } from './events.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Post()
  @Roles(Role.Admin, Role.User)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateEventDto) {
    return this.eventsService.create(user, dto);
  }

  @Get()
  @Roles(Role.Admin, Role.User)
  list(
    @CurrentUser() user: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.eventsService.findAll(user, from, to);
  }

  @Patch(':eventId')
  @Roles(Role.Admin, Role.User)
  update(
    @Param('eventId') eventId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateEventDto,
  ) {
    return this.eventsService.update(eventId, user, dto);
  }

  @Delete(':eventId')
  @Roles(Role.Admin, Role.User)
  remove(
    @Param('eventId') eventId: string,
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: 'this_event' | 'future_events' | 'full_series',
    @Query('occurrenceDate') occurrenceDate?: string,
  ) {
    return this.eventsService.remove(
      eventId,
      user,
      scope ?? 'full_series',
      occurrenceDate,
    );
  }
}
