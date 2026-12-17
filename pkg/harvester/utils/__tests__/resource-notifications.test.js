import { NotificationLevel } from '@shell/types/notifications';
import { RESOURCE_STATE, syncResourceNotifications, registerResourceNotifications } from '../resource-notifications';
import { restoreProgress } from '../restore-notifications';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const t = (key) => key;

const upload = {
  type:         'example.io.upload',
  prefix:       'upload/',
  state:        (item) => (item.done ? RESOURCE_STATE.DONE : RESOURCE_STATE.RUNNING),
  notification: (item, _t, cluster) => ({
    id:       `upload/${ cluster }/${ item.metadata.namespace }/${ item.metadata.name }`,
    level:    NotificationLevel.Task,
    title:    `Uploading ${ item.metadata.name }`,
    message:  '',
    progress: item.percent
  }),
  signature: (item) => [item.percent, item.done]
};

const item = (percent, done = false) => ({
  metadata: { namespace: 'default', name: 'img' }, percent, done
});

describe('resource notifications for another kind of resource', () => {
  it('should add and update a notification built from its own definition', () => {
    const added = syncResourceNotifications(upload, [item(10)], [], t, 'local');

    expect(added).toStrictEqual([{ type: 'add', notification: expect.objectContaining({ id: 'upload/local/default/img', progress: 10 }) }]);

    const updated = syncResourceNotifications(upload, [item(60)], [added[0].notification], t, 'local');

    expect(updated).toStrictEqual([{ type: 'update', notification: { id: 'upload/local/default/img', progress: 60 } }]);
  });

  it('should register next to the restore notifications on the same store', async() => {
    const getters = {
      clusterId:             'local',
      'harvester/schemaFor': () => true,
      'harvester/haveAll':   () => true,
      'harvester/all':       (type) => (type === upload.type ? [item(10)] : []),
      'notifications/all':   [],
      'i18n/t':              t
    };
    const dispatch = jest.fn(() => Promise.resolve());
    const store = {
      getters,
      dispatch,
      watch: jest.fn((getter, callback, opts) => {
        if (opts?.immediate) {
          callback(getter({}, getters));
        }
      })
    };

    registerResourceNotifications(store, restoreProgress);
    registerResourceNotifications(store, upload);

    await flush();

    expect(store.watch).toHaveBeenCalledTimes(4);
    expect(dispatch).toHaveBeenCalledWith('notifications/add', expect.objectContaining({ id: 'upload/local/default/img' }));

    registerResourceNotifications(store, upload);

    expect(store.watch).toHaveBeenCalledTimes(4);
  });
});
