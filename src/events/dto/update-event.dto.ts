import {
  IsArray,
  IsDateString,
  IsEnum,
  IsMongoId,
  IsOptional,
  IsString,
  IsUrl,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RecurrenceDto } from './create-event.dto';

export enum UpdateScope {
  ThisEvent = 'this_event',
  FutureEvents = 'future_events',
  FullSeries = 'full_series',
}

export class UpdateEventDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  attendeeIds?: string[];

  @IsOptional()
  @IsUrl()
  meetingLink?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => RecurrenceDto)
  recurrence?: RecurrenceDto;

  @IsOptional()
  @IsEnum(UpdateScope)
  updateScope?: UpdateScope;

  @IsOptional()
  @IsDateString()
  occurrenceDate?: string;
}
