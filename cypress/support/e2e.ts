// Commands, reporters and the accessibility checks shared with rancher/dashboard
import '@rancher/cypress/support/e2e';
import { quietSubscribeSockets } from '@/cypress/support/quiet-sockets';
import {
  isRecording, loginToRecordedHarvester, logoutOfRecordedHarvester, trackApiRequests, waitForApiIdle
} from '@/cypress/support/recorded';

// `yarn e2e:record` runs the specs against a real Harvester, so they log in there, and lets each page
// finish its requests before the next test, so the recording has the ones a page makes late too.
// A replay has no live updates: its subscribe sockets stay quiet instead of failing
if (isRecording()) {
  beforeEach(loginToRecordedHarvester);
  Cypress.on('window:before:load', trackApiRequests);
  afterEach(waitForApiIdle);
  after(logoutOfRecordedHarvester);
  // A screenshot holds the page's timers back by default. axios can't cancel its progress timer then, and
  // fails when the timer runs with nothing to report, which only happens with slow, live responses
  Cypress.Screenshot.defaults({ disableTimersAndAnimations: false });
} else {
  Cypress.on('window:before:load', quietSubscribeSockets);
}
