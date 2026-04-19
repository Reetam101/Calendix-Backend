import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Role } from '../common/enums/role.enum';
import { AuthUser } from '../common/interfaces/auth-user.interface';
import {
  CreateEventDto,
  RecurrenceDto,
  RecurrenceFrequency,
  WeekDay,
} from './dto/create-event.dto';
import { UpdateEventDto, UpdateScope } from './dto/update-event.dto';
import { Event, EventDocument } from './schemas/event.schema';

type DeleteScope = 'this_event' | 'future_events' | 'full_series';

type EventOccurrence = {
  _id: string;
  seriesEventId: string;
  occurrenceDate: string;
  isRecurringInstance: boolean;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  meetingLink: string;
  attendeeIds: string[];
  ownerId: string;
  recurrence?: EventDocument['recurrence'];
};

@Injectable()
export class EventsService {
  constructor(
    @InjectModel(Event.name) private readonly eventModel: Model<EventDocument>,
  ) {}

  create(currentUser: AuthUser, dto: CreateEventDto) {
    return this.eventModel.create({
      title: dto.title,
      description: dto.description ?? '',
      startsAt: new Date(dto.startsAt),
      endsAt: new Date(dto.endsAt),
      meetingLink: dto.meetingLink ?? '',
      attendeeIds: (dto.attendeeIds ?? []).map((id) => new Types.ObjectId(id)),
      ownerId: new Types.ObjectId(currentUser.userId),
      recurrence: dto.recurrence
        ? this.sanitizeRecurrence(dto.recurrence)
        : undefined,
      recurrenceExceptionDates: [],
      recurrenceOverrides: [],
    });
  }

  async findAll(currentUser: AuthUser, from?: string, to?: string) {
    const now = new Date();
    const rangeFrom = from ? new Date(from) : now;
    const rangeTo = to
      ? new Date(to)
      : new Date(rangeFrom.getTime() + 1000 * 60 * 60 * 24 * 90);

    if (Number.isNaN(rangeFrom.getTime()) || Number.isNaN(rangeTo.getTime())) {
      throw new BadRequestException('Invalid from/to date range.');
    }

    if (rangeTo < rangeFrom) {
      throw new BadRequestException('`to` must be later than `from`.');
    }

    const events =
      currentUser.role === Role.Admin
        ? await this.eventModel.find().sort({ startsAt: 1 })
        : await this.eventModel
            .find({
              $or: [
                { ownerId: new Types.ObjectId(currentUser.userId) },
                { attendeeIds: new Types.ObjectId(currentUser.userId) },
              ],
            })
            .sort({ startsAt: 1 });

    return events
      .flatMap((event) =>
        this.expandEventToOccurrences(event, rangeFrom, rangeTo),
      )
      .sort(
        (a, b) =>
          new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime(),
      );
  }

  async remove(
    eventId: string,
    currentUser: AuthUser,
    scope: DeleteScope,
    occurrenceDate?: string,
  ) {
    const event = await this.eventModel.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found.');
    }

    this.assertMutationAccess(event, currentUser);

    if (!event.recurrence || scope === 'full_series') {
      await event.deleteOne();
      return { deleted: true, scope: 'full_series' };
    }

    if (scope === 'this_event') {
      const occurrence = this.requireOccurrenceDate(occurrenceDate);
      if (
        !event.recurrenceExceptionDates.some(
          (date) => date.getTime() === occurrence.getTime(),
        )
      ) {
        event.recurrenceExceptionDates.push(occurrence);
      }

      event.recurrenceOverrides = event.recurrenceOverrides.filter(
        (override) =>
          override.occurrenceDate.getTime() !== occurrence.getTime(),
      );

      await event.save();
      return {
        deleted: true,
        scope: 'this_event',
        occurrenceDate: occurrence.toISOString(),
      };
    }

    const splitDate = this.requireOccurrenceDate(occurrenceDate);
    if (splitDate <= event.startsAt) {
      await event.deleteOne();
      return { deleted: true, scope: 'full_series' };
    }

    event.recurrence.until = new Date(splitDate.getTime() - 1);
    event.recurrenceExceptionDates = event.recurrenceExceptionDates.filter(
      (date) => date < splitDate,
    );
    event.recurrenceOverrides = event.recurrenceOverrides.filter(
      (override) => override.occurrenceDate < splitDate,
    );
    await event.save();

    return {
      deleted: true,
      scope: 'future_events',
      occurrenceDate: splitDate.toISOString(),
    };
  }

  async update(eventId: string, currentUser: AuthUser, dto: UpdateEventDto) {
    const event = await this.eventModel.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found.');
    }

    this.assertMutationAccess(event, currentUser);

    const updateScope = dto.updateScope ?? UpdateScope.ThisEvent;

    if (!event.recurrence || updateScope === UpdateScope.FullSeries) {
      this.applySeriesPatch(event, dto);
      await event.save();
      return { event, updateScope: UpdateScope.FullSeries };
    }

    if (updateScope === UpdateScope.ThisEvent) {
      if (dto.recurrence) {
        throw new BadRequestException(
          'Recurrence updates are not supported for this_event scope.',
        );
      }

      const occurrence = this.requireOccurrenceDate(dto.occurrenceDate);
      this.upsertOccurrenceOverride(event, dto, occurrence);
      await event.save();
      return {
        event,
        updateScope,
        occurrenceDate: occurrence.toISOString(),
      };
    }

    const splitDate = this.requireOccurrenceDate(dto.occurrenceDate);
    if (splitDate <= event.startsAt) {
      this.applySeriesPatch(event, dto);
      await event.save();
      return {
        event,
        updateScope: UpdateScope.FullSeries,
        note: 'Split date is at or before series start. Applied as full series update.',
      };
    }

    event.recurrence.until = new Date(splitDate.getTime() - 1);
    event.recurrenceExceptionDates = event.recurrenceExceptionDates.filter(
      (date) => date < splitDate,
    );
    event.recurrenceOverrides = event.recurrenceOverrides.filter(
      (override) => override.occurrenceDate < splitDate,
    );
    await event.save();

    const originalDurationMs =
      event.endsAt.getTime() - event.startsAt.getTime();
    const newStartsAt = dto.startsAt ? new Date(dto.startsAt) : splitDate;
    const newEndsAt = dto.endsAt
      ? new Date(dto.endsAt)
      : new Date(newStartsAt.getTime() + originalDurationMs);

    const newEvent = await this.eventModel.create({
      title: dto.title ?? event.title,
      description: dto.description ?? event.description,
      startsAt: newStartsAt,
      endsAt: newEndsAt,
      meetingLink: dto.meetingLink ?? event.meetingLink,
      attendeeIds:
        dto.attendeeIds !== undefined
          ? dto.attendeeIds.map((id) => new Types.ObjectId(id))
          : event.attendeeIds,
      ownerId: event.ownerId,
      recurrence: dto.recurrence
        ? this.sanitizeRecurrence(dto.recurrence)
        : event.recurrence,
      recurrenceExceptionDates: [],
      recurrenceOverrides: [],
    });

    return {
      previousSeries: event,
      updatedSeries: newEvent,
      updateScope,
      occurrenceDate: splitDate.toISOString(),
    };
  }

  private sanitizeRecurrence(recurrence: RecurrenceDto) {
    return {
      ...recurrence,
      interval: recurrence.interval ?? 1,
      until: recurrence.until ? new Date(recurrence.until) : undefined,
      byWeekDays: recurrence.byWeekDays ?? [],
      byMonthDay: recurrence.byMonthDay ?? [],
      byMonth: recurrence.byMonth ?? [],
    };
  }

  private applySeriesPatch(event: EventDocument, dto: UpdateEventDto) {
    if (dto.title !== undefined) event.title = dto.title;
    if (dto.description !== undefined) event.description = dto.description;
    if (dto.startsAt !== undefined) event.startsAt = new Date(dto.startsAt);
    if (dto.endsAt !== undefined) event.endsAt = new Date(dto.endsAt);
    if (dto.meetingLink !== undefined) event.meetingLink = dto.meetingLink;

    if (dto.attendeeIds !== undefined) {
      event.attendeeIds = dto.attendeeIds.map((id) => new Types.ObjectId(id));
    }

    if (dto.recurrence !== undefined) {
      event.recurrence = this.sanitizeRecurrence(dto.recurrence);
    }
  }

  private upsertOccurrenceOverride(
    event: EventDocument,
    dto: UpdateEventDto,
    occurrenceDate: Date,
  ) {
    const overrideIndex = event.recurrenceOverrides.findIndex(
      (override) =>
        override.occurrenceDate.getTime() === occurrenceDate.getTime(),
    );

    const nextOverride = {
      occurrenceDate,
      title: dto.title,
      description: dto.description,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : undefined,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
      meetingLink: dto.meetingLink,
      attendeeIds:
        dto.attendeeIds !== undefined
          ? dto.attendeeIds.map((id) => new Types.ObjectId(id))
          : undefined,
    };

    if (overrideIndex === -1) {
      event.recurrenceOverrides.push(nextOverride);
      return;
    }

    event.recurrenceOverrides[overrideIndex] = {
      ...event.recurrenceOverrides[overrideIndex],
      ...nextOverride,
    };
  }

  private assertMutationAccess(event: EventDocument, currentUser: AuthUser) {
    const isOwner = event.ownerId.toString() === currentUser.userId;
    const isAdmin = currentUser.role === Role.Admin;
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException(
        'Only the owner or admin can modify an event.',
      );
    }
  }

  private requireOccurrenceDate(occurrenceDate?: string) {
    if (!occurrenceDate) {
      throw new BadRequestException(
        'occurrenceDate is required for this scope.',
      );
    }

    const parsed = new Date(occurrenceDate);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('Invalid occurrenceDate.');
    }

    return parsed;
  }

  private expandEventToOccurrences(
    event: EventDocument,
    rangeFrom: Date,
    rangeTo: Date,
  ): EventOccurrence[] {
    if (!event.recurrence) {
      if (!this.intersects(event.startsAt, event.endsAt, rangeFrom, rangeTo)) {
        return [];
      }

      return [this.toOccurrence(event, event.startsAt, event.endsAt, false)];
    }

    const recurrence = event.recurrence;
    const interval = recurrence.interval ?? 1;
    const durationMs = event.endsAt.getTime() - event.startsAt.getTime();
    const exceptionTimes = new Set(
      (event.recurrenceExceptionDates ?? []).map((date) => date.getTime()),
    );
    const overrideMap = new Map(
      (event.recurrenceOverrides ?? []).map((override) => [
        override.occurrenceDate.getTime(),
        override,
      ]),
    );
    console.log('exceptionTimes', exceptionTimes);
    console.log('overrideMap', overrideMap);
    const occurrences: EventOccurrence[] = [];
    let emittedCount = 0;
    let periodIndex = 0;

    while (periodIndex < 5000) {
      const periodAnchor = this.getPeriodAnchor(
        event.startsAt,
        recurrence.frequency,
        interval,
        periodIndex,
      );

      console.log('periodAnchor', periodAnchor);
      if (recurrence.until && periodAnchor > recurrence.until) {
        break;
      }

      if (
        this.isPeriodBeyondRange(periodAnchor, recurrence.frequency, rangeTo)
      ) {
        break;
      }

      const candidateStarts = this.buildCandidatesForPeriod(
        event.startsAt,
        periodAnchor,
        recurrence,
      );

      console.log('candidateStarts', candidateStarts);

      for (const candidateStart of candidateStarts) {
        if (candidateStart < event.startsAt) {
          continue;
        }

        if (recurrence.until && candidateStart > recurrence.until) {
          continue;
        }

        emittedCount += 1;
        if (recurrence.count && emittedCount > recurrence.count) {
          return occurrences;
        }

        const occurrenceStart = candidateStart;
        const occurrenceEnd = new Date(occurrenceStart.getTime() + durationMs);

        if (
          this.intersects(occurrenceStart, occurrenceEnd, rangeFrom, rangeTo) &&
          !exceptionTimes.has(occurrenceStart.getTime())
        ) {
          const override = overrideMap.get(occurrenceStart.getTime());
          const startsAt = override?.startsAt ?? occurrenceStart;
          const endsAt = override?.endsAt ?? occurrenceEnd;
          occurrences.push(
            this.toOccurrence(event, startsAt, endsAt, true, override),
          );
        }
      }

      periodIndex += 1;
    }

    return occurrences;
  }

  private toOccurrence(
    event: EventDocument,
    startsAt: Date,
    endsAt: Date,
    isRecurringInstance: boolean,
    override?: EventDocument['recurrenceOverrides'][number],
  ): EventOccurrence {
    const occurrenceIso = startsAt.toISOString();
    return {
      _id: isRecurringInstance ? `${event.id}::${occurrenceIso}` : event.id,
      seriesEventId: event.id,
      occurrenceDate: occurrenceIso,
      isRecurringInstance,
      title: override?.title ?? event.title,
      description: override?.description ?? event.description,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      meetingLink: override?.meetingLink ?? event.meetingLink,
      attendeeIds: (override?.attendeeIds !== undefined
        ? override.attendeeIds
        : event.attendeeIds
      ).map((id) => id.toString()),
      ownerId: event.ownerId.toString(),
      recurrence: event.recurrence,
    };
  }

  private getPeriodAnchor(
    startsAt: Date,
    frequency: RecurrenceFrequency,
    interval: number,
    periodIndex: number,
  ) {
    const step = interval * periodIndex;
    switch (frequency) {
      case RecurrenceFrequency.Daily:
        return this.addUtcDays(startsAt, step);
      case RecurrenceFrequency.Weekly:
        return this.addUtcDays(startsAt, step * 7);
      case RecurrenceFrequency.Monthly:
        return this.addUtcMonths(startsAt, step);
      case RecurrenceFrequency.Yearly:
        return this.addUtcYears(startsAt, step);
      default:
        return this.addUtcDays(startsAt, step);
    }
  }

  private buildCandidatesForPeriod(
    startsAt: Date,
    periodAnchor: Date,
    recurrence: EventDocument['recurrence'],
  ) {
    if (!recurrence) {
      return [] as Date[];
    }

    const byWeekDays = recurrence.byWeekDays ?? [];
    const byMonthDay = recurrence.byMonthDay ?? [];
    const byMonth = recurrence.byMonth ?? [];
    const candidates: Date[] = [];

    switch (recurrence.frequency) {
      case RecurrenceFrequency.Daily: {
        if (
          this.matchesDateFilters(periodAnchor, byWeekDays, byMonthDay, byMonth)
        ) {
          candidates.push(periodAnchor);
        }
        break;
      }
      case RecurrenceFrequency.Weekly: {
        const selectedDays =
          byWeekDays.length > 0
            ? byWeekDays
            : [this.utcDayToWeekDay(startsAt.getUTCDay())];
        const weekStart = this.startOfUtcWeek(periodAnchor);

        for (const weekDay of selectedDays) {
          const dayIndex = this.weekDayToUtcDay(weekDay);
          console.log('weekDay ---- ', weekDay, 'dayIndex', dayIndex);
          const candidateDate = this.addUtcDays(weekStart, dayIndex);
          console.log('candidateDate ---', candidateDate);
          candidates.push(this.withUtcTime(candidateDate, startsAt));
        }
        break;
      }
      case RecurrenceFrequency.Monthly: {
        if (
          byMonth.length > 0 &&
          !byMonth.includes(periodAnchor.getUTCMonth() + 1)
        ) {
          break;
        }

        const selectedMonthDays =
          byMonthDay.length > 0 ? byMonthDay : [startsAt.getUTCDate()];
        for (const monthDay of selectedMonthDays) {
          const candidate = this.createUtcDateIfValid(
            periodAnchor.getUTCFullYear(),
            periodAnchor.getUTCMonth(),
            monthDay,
            startsAt,
          );
          if (candidate) {
            candidates.push(candidate);
          }
        }
        break;
      }
      case RecurrenceFrequency.Yearly: {
        const selectedMonths =
          byMonth.length > 0 ? byMonth : [startsAt.getUTCMonth() + 1];
        const selectedMonthDays =
          byMonthDay.length > 0 ? byMonthDay : [startsAt.getUTCDate()];

        for (const month of selectedMonths) {
          for (const monthDay of selectedMonthDays) {
            const candidate = this.createUtcDateIfValid(
              periodAnchor.getUTCFullYear(),
              month - 1,
              monthDay,
              startsAt,
            );
            if (candidate) {
              candidates.push(candidate);
            }
          }
        }
        break;
      }
      default:
        candidates.push(periodAnchor);
        break;
    }

    return candidates.sort((a, b) => a.getTime() - b.getTime());
  }

  private isPeriodBeyondRange(
    periodAnchor: Date,
    frequency: RecurrenceFrequency,
    rangeTo: Date,
  ) {
    switch (frequency) {
      case RecurrenceFrequency.Weekly:
        return this.startOfUtcWeek(periodAnchor) > rangeTo;
      case RecurrenceFrequency.Monthly:
        return (
          Date.UTC(
            periodAnchor.getUTCFullYear(),
            periodAnchor.getUTCMonth(),
            1,
          ) > rangeTo.getTime()
        );
      case RecurrenceFrequency.Yearly:
        return (
          Date.UTC(periodAnchor.getUTCFullYear(), 0, 1) > rangeTo.getTime()
        );
      default:
        return periodAnchor > rangeTo;
    }
  }

  private matchesDateFilters(
    date: Date,
    byWeekDays: WeekDay[],
    byMonthDay: number[],
    byMonth: number[],
  ) {
    if (byWeekDays.length > 0) {
      const day = this.utcDayToWeekDay(date.getUTCDay());
      if (!byWeekDays.includes(day)) {
        return false;
      }
    }

    if (byMonthDay.length > 0 && !byMonthDay.includes(date.getUTCDate())) {
      return false;
    }

    if (byMonth.length > 0 && !byMonth.includes(date.getUTCMonth() + 1)) {
      return false;
    }

    return true;
  }

  private addUtcDays(date: Date, days: number) {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + days);
    return next;
  }

  private addUtcMonths(date: Date, months: number) {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    const targetMonth = month + months;
    const targetYear = year + Math.floor(targetMonth / 12);
    const normalizedMonth = ((targetMonth % 12) + 12) % 12;
    const lastDay = this.lastUtcDayOfMonth(targetYear, normalizedMonth);
    const normalizedDay = Math.min(day, lastDay);

    return new Date(
      Date.UTC(
        targetYear,
        normalizedMonth,
        normalizedDay,
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        date.getUTCMilliseconds(),
      ),
    );
  }

  private addUtcYears(date: Date, years: number) {
    const targetYear = date.getUTCFullYear() + years;
    const month = date.getUTCMonth();
    const day = Math.min(
      date.getUTCDate(),
      this.lastUtcDayOfMonth(targetYear, month),
    );
    return new Date(
      Date.UTC(
        targetYear,
        month,
        day,
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        date.getUTCMilliseconds(),
      ),
    );
  }

  private startOfUtcWeek(date: Date) {
    const start = new Date(date);
    start.setUTCDate(start.getUTCDate() - start.getUTCDay());
    start.setUTCHours(0, 0, 0, 0);
    return start;
  }

  private withUtcTime(date: Date, sourceTime: Date) {
    const output = new Date(date);
    output.setUTCHours(
      sourceTime.getUTCHours(),
      sourceTime.getUTCMinutes(),
      sourceTime.getUTCSeconds(),
      sourceTime.getUTCMilliseconds(),
    );
    return output;
  }

  private createUtcDateIfValid(
    year: number,
    month: number,
    day: number,
    sourceTime: Date,
  ) {
    if (day < 1 || day > 31 || month < 0 || month > 11) {
      return null;
    }

    const lastDay = this.lastUtcDayOfMonth(year, month);
    if (day > lastDay) {
      return null;
    }

    return new Date(
      Date.UTC(
        year,
        month,
        day,
        sourceTime.getUTCHours(),
        sourceTime.getUTCMinutes(),
        sourceTime.getUTCSeconds(),
        sourceTime.getUTCMilliseconds(),
      ),
    );
  }

  private lastUtcDayOfMonth(year: number, month: number) {
    return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  }

  private utcDayToWeekDay(utcDay: number) {
    const weekDayMap: WeekDay[] = [
      WeekDay.Sunday,
      WeekDay.Monday,
      WeekDay.Tuesday,
      WeekDay.Wednesday,
      WeekDay.Thursday,
      WeekDay.Friday,
      WeekDay.Saturday,
    ];
    return weekDayMap[utcDay];
  }

  private weekDayToUtcDay(weekDay: WeekDay) {
    const map: Record<WeekDay, number> = {
      [WeekDay.Sunday]: 0,
      [WeekDay.Monday]: 1,
      [WeekDay.Tuesday]: 2,
      [WeekDay.Wednesday]: 3,
      [WeekDay.Thursday]: 4,
      [WeekDay.Friday]: 5,
      [WeekDay.Saturday]: 6,
    };
    return map[weekDay];
  }

  private intersects(start: Date, end: Date, rangeStart: Date, rangeEnd: Date) {
    return start <= rangeEnd && end >= rangeStart;
  }
}
