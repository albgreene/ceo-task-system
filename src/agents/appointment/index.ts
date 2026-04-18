/**
 * AppointmentAgent
 * Proposes meeting times via Slack, schedules on Google Calendar
 */

import { google } from 'googleapis';
import { createLogger } from '../../shared/logger.js';
import { isConfigured } from '../../shared/config.js';
import { getAuthedClient } from '../google-auth.js';
import { getSlackAgent } from '../slack/slack-agent.js';
import { getStorage } from '../../memory/simple-storage.js';
import type { MeetingRequest, MeetingDetails } from '../../shared/types.js';

const logger = createLogger({ module: 'appointment-agent' });

export class AppointmentAgent {
  /**
   * Check availability via Google Calendar freebusy API
   */
  async checkAvailability(start: string, end: string): Promise<boolean> {
    const auth = await getAuthedClient();
    const calendar = google.calendar({ version: 'v3', auth });

    const res = await calendar.freebusy.query({
      requestBody: {
        timeMin: start,
        timeMax: end,
        items: [{ id: 'primary' }],
      },
    });

    const busy = res.data.calendars?.['primary']?.busy ?? [];
    return busy.length === 0;
  }

  /**
   * Propose meeting times via Slack for CEO approval
   */
  async proposeMeeting(request: MeetingRequest): Promise<void> {
    if (!isConfigured('slack')) {
      logger.warn('Slack not configured, cannot propose meeting');
      return;
    }

    // Generate 3 proposed time slots (next 3 business days at 10am, 2pm, 4pm)
    const proposedTimes = this.generateProposedTimes(request);

    const slack = getSlackAgent();
    const storage = getStorage();
    const threadInfo = await storage.getSlackThread(request.task_id);

    const timesText = proposedTimes
      .map((t, i) => {
        const date = new Date(t);
        const formatted = date.toLocaleString('en-US', {
          weekday: 'long',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        });
        return `*${String.fromCharCode(65 + i)}.* ${formatted}`;
      })
      .join('\n');

    const message = `:calendar: *Meeting Proposal: ${request.title}*\n\n` +
      `*Duration:* ${request.duration_minutes} minutes\n` +
      `*Attendees:* ${request.attendees.join(', ') || 'TBD'}\n\n` +
      `*Proposed Times:*\n${timesText}\n\n` +
      `_Reply with a letter to confirm, or suggest a different time._`;

    if (threadInfo) {
      await slack.postFollowUp(threadInfo.threadTs, message, threadInfo.channel);
    } else {
      // Post as new message if no existing thread
      const config = await import('../../shared/config.js');
      const appConfig = config.loadConfig();
      const client = new (await import('@slack/web-api')).WebClient(appConfig.SLACK_BOT_TOKEN);
      await client.chat.postMessage({
        channel: appConfig.SLACK_CHANNEL_ID,
        text: message,
      });
    }

    logger.info({ taskId: request.task_id, times: proposedTimes.length }, 'Meeting proposal sent to Slack');
  }

  /**
   * Schedule a confirmed meeting on Google Calendar
   */
  async scheduleMeeting(request: MeetingRequest & { confirmed_time: string }): Promise<MeetingDetails> {
    const auth = await getAuthedClient();
    const calendar = google.calendar({ version: 'v3', auth });

    const startTime = new Date(request.confirmed_time);
    const endTime = new Date(startTime.getTime() + request.duration_minutes * 60 * 1000);

    const event = await calendar.events.insert({
      calendarId: 'primary',
      conferenceDataVersion: 1,
      requestBody: {
        summary: request.title,
        description: request.description,
        start: { dateTime: startTime.toISOString() },
        end: { dateTime: endTime.toISOString() },
        attendees: request.attendees.map(email => ({ email })),
        conferenceData: {
          createRequest: {
            requestId: request.task_id,
            conferenceSolutionKey: { type: 'hangoutsMeet' },
          },
        },
      },
    });

    const meetLink = event.data.conferenceData?.entryPoints?.find(
      ep => ep.entryPointType === 'video'
    )?.uri;

    const details: MeetingDetails = {
      task_id: request.task_id,
      event_id: event.data.id ?? '',
      title: request.title,
      start_time: startTime.toISOString(),
      end_time: endTime.toISOString(),
      attendees: request.attendees,
      ...(meetLink ? { meeting_link: meetLink } : {}),
      calendar_link: event.data.htmlLink ?? '',
    };

    logger.info({ taskId: request.task_id, eventId: details.event_id }, 'Meeting scheduled on Google Calendar');

    // Notify in Slack
    if (isConfigured('slack')) {
      const storage = getStorage();
      const threadInfo = await storage.getSlackThread(request.task_id);
      if (threadInfo) {
        const slack = getSlackAgent();
        const msg = `:white_check_mark: *Meeting Scheduled!*\n` +
          `*${details.title}*\n` +
          `${new Date(details.start_time).toLocaleString()} - ${new Date(details.end_time).toLocaleTimeString()}\n` +
          (details.meeting_link ? `*Meet Link:* ${details.meeting_link}\n` : '') +
          `*Calendar:* ${details.calendar_link}`;
        await slack.postFollowUp(threadInfo.threadTs, msg, threadInfo.channel);
      }
    }

    return details;
  }

  private generateProposedTimes(request: MeetingRequest): string[] {
    if (request.preferred_times && request.preferred_times.length > 0) {
      return request.preferred_times.slice(0, 3);
    }

    const times: string[] = [];
    const now = new Date();
    let daysAdded = 0;
    const hours = [10, 14, 16]; // 10am, 2pm, 4pm

    while (times.length < 3) {
      const day = new Date(now);
      day.setDate(now.getDate() + 1 + daysAdded);
      daysAdded++;

      // Skip weekends
      if (day.getDay() === 0 || day.getDay() === 6) continue;

      const hour = hours[times.length % hours.length] ?? 10;
      day.setHours(hour, 0, 0, 0);
      times.push(day.toISOString());
    }

    return times;
  }
}

let appointmentAgentInstance: AppointmentAgent | null = null;

export function getAppointmentAgent(): AppointmentAgent {
  if (!appointmentAgentInstance) {
    appointmentAgentInstance = new AppointmentAgent();
  }
  return appointmentAgentInstance;
}
