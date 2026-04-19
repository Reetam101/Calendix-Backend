import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import { RecurrenceFrequency, WeekDay } from '../dto/create-event.dto';

export type EventDocument = HydratedDocument<Event>;

@Schema({ _id: false })
export class Recurrence {
  @Prop({ enum: RecurrenceFrequency })
  frequency!: RecurrenceFrequency;

  @Prop({ default: 1 })
  interval?: number;

  @Prop({ type: Date })
  until?: Date;

  @Prop()
  count?: number;

  @Prop({ type: [String], enum: WeekDay, default: [] })
  byWeekDays?: WeekDay[];

  @Prop({ type: [Number], default: [] })
  byMonthDay?: number[];

  @Prop({ type: [Number], default: [] })
  byMonth?: number[];
}

const RecurrenceSchema = SchemaFactory.createForClass(Recurrence);

@Schema({ _id: false })
export class RecurrenceOverride {
  @Prop({ type: Date, required: true })
  occurrenceDate!: Date;

  @Prop()
  title?: string;

  @Prop()
  description?: string;

  @Prop({ type: Date })
  startsAt?: Date;

  @Prop({ type: Date })
  endsAt?: Date;

  @Prop()
  meetingLink?: string;

  @Prop({ type: [{ type: SchemaTypes.ObjectId, ref: User.name }] })
  attendeeIds?: Types.ObjectId[];
}

const RecurrenceOverrideSchema =
  SchemaFactory.createForClass(RecurrenceOverride);

@Schema({ timestamps: true })
export class Event {
  @Prop({ required: true })
  title!: string;

  @Prop({ default: '' })
  description!: string;

  @Prop({ type: Date, required: true })
  startsAt!: Date;

  @Prop({ type: Date, required: true })
  endsAt!: Date;

  @Prop({ type: String, default: '' })
  meetingLink!: string;

  @Prop({ type: [{ type: SchemaTypes.ObjectId, ref: User.name }], default: [] })
  attendeeIds!: Types.ObjectId[];

  @Prop({ type: SchemaTypes.ObjectId, ref: User.name, required: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: RecurrenceSchema })
  recurrence?: Recurrence;

  @Prop({ type: [Date], default: [] })
  recurrenceExceptionDates!: Date[];

  @Prop({ type: [RecurrenceOverrideSchema], default: [] })
  recurrenceOverrides!: RecurrenceOverride[];
}

export const EventSchema = SchemaFactory.createForClass(Event);
