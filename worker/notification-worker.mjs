import { discoverNotifications, dispatchNotifications } from './notification-producer.mjs';
import { processNotification } from './notification-consumer.mjs';

export default {
  async scheduled(controller,env){
    if(env.NOTIFICATION_ENABLED!=='true')return;
    await discoverNotifications(env);
    await dispatchNotifications(env);
  },
  async queue(batch,env){
    if(env.NOTIFICATION_ENABLED!=='true'){for(const message of batch.messages)message.retry({delaySeconds:900});return;}
    for(const message of batch.messages){
      try{await processNotification(env,message.body?.jobId);message.ack();}
      catch{message.retry({delaySeconds:120});}
    }
  }
};
