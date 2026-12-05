import { describe, expect, it } from 'vitest';
import { kafkaCodeGenerators } from './kafka';
import { mqttCodeGenerators } from './mqtt';
import { socketioCodeGenerators } from './socketio';

describe('Socket.IO code generators', () => {
  const options = {
    url: 'https://{{host}}',
    namespace: '/chat',
    path: '/ws/socket.io',
    transports: ['websocket'],
    query: { room: 'lobby' },
    headers: { 'X-Trace': '1' },
    authKeys: ['token'],
    eventName: 'message',
    args: '[{"id":1,"ok":true,"none":null},"hi"]',
  };

  it('generates a socket.io-client snippet', () => {
    expect(socketioCodeGenerators.javascript.generate(options)).toMatchInlineSnapshot(`
      "// npm i socket.io-client
      import { io } from 'socket.io-client';

      const socket = io("https://{{host}}/chat", {
        path: "/ws/socket.io",
        transports: ["websocket"],
        query: {"room":"lobby"},
        extraHeaders: {"X-Trace":"1"},
        auth: {
          "token": process.env.SOCKETIO_AUTH_TOKEN
        }
      });

      socket.on('connect', () => {
        console.log('Connected', socket.id);
        socket.emit("message", {"id":1,"ok":true,"none":null}, "hi");
      });

      socket.onAny((event, ...args) => {
        console.log('Received:', event, args);
      });

      socket.on('connect_error', (err) => console.error('Connect error:', err.message));
      socket.on('disconnect', (reason) => console.log('Disconnected:', reason));
      "
    `);
  });

  it('generates a python-socketio snippet', () => {
    expect(socketioCodeGenerators.python.generate(options)).toMatchInlineSnapshot(`
      "# pip install "python-socketio[client]"
      import os

      import socketio

      sio = socketio.Client()


      @sio.event(namespace="/chat")
      def connect():
          print("Connected")
          sio.emit("message", ({"id": 1, "ok": True, "none": None}, "hi"), namespace="/chat")


      @sio.on("*", namespace="/chat")
      def catch_all(event, *args):
          print("Received:", event, args)


      sio.connect(
          "https://{{host}}?room=lobby",
          namespaces=["/chat"],
          socketio_path="/ws/socket.io",
          transports=["websocket"],
          headers={"X-Trace": "1"},
          auth={"token": os.environ["SOCKETIO_AUTH_TOKEN"]},
      )
      sio.wait()
      "
    `);
  });

  it('joins the namespace like the runtime: before the query, without a double slash', () => {
    const js = (url: string) =>
      socketioCodeGenerators.javascript.generate({ url, namespace: '/chat' });
    expect(js('https://io.example.com/?token=abc')).toContain(
      'io("https://io.example.com/chat?token=abc")'
    );
    expect(js('https://io.example.com/')).toContain('io("https://io.example.com/chat")');
    expect(js('{{base}}/?t=1')).toContain('io("{{base}}/chat?t=1")');
  });

  it('never embeds handshake auth values', () => {
    for (const g of Object.values(socketioCodeGenerators)) {
      const code = g.generate({ ...options, authKeys: ['token'] });
      expect(code).toContain('token');
      expect(code).not.toContain('s3cret');
    }
  });

  it('emits a single non-JSON argument as a string', () => {
    const code = socketioCodeGenerators.javascript.generate({
      url: 'http://localhost:3000',
      eventName: 'ping',
      args: 'not json',
    });
    expect(code).toContain('socket.emit("ping", "not json");');
  });
});

describe('Kafka code generators', () => {
  const options = {
    brokers: ['{{broker}}:9092', 'b2:9092'],
    clientId: 'restura',
    securityProtocol: 'SASL_SSL' as const,
    sasl: { mechanism: 'SCRAM-SHA-256', username: 'alice' },
    topic: 'orders',
    key: 'order-1',
    value: '{"total":3}',
    headers: { source: 'restura' },
    acks: -1 as const,
    compression: 'gzip',
  };

  it('generates a kafkajs producer', () => {
    expect(kafkaCodeGenerators.javascript.generate(options)).toMatchInlineSnapshot(`
      "// npm i kafkajs
      const { Kafka, CompressionTypes } = require('kafkajs');

      const kafka = new Kafka({
        clientId: "restura",
        brokers: ["{{broker}}:9092","b2:9092"],
        ssl: true,
        sasl: {
          mechanism: "scram-sha-256",
          username: "alice",
          password: process.env.KAFKA_PASSWORD,
        },
      });

      const producer = kafka.producer();

      async function main() {
        await producer.connect();
        await producer.send({
          topic: "orders",
          acks: -1,
          compression: CompressionTypes.GZIP,
          messages: [{ key: "order-1", value: "{\\"total\\":3}", headers: {"source":"restura"} }],
        });
        await producer.disconnect();
      }

      main().catch(console.error);
      "
    `);
  });

  it('generates a confluent-kafka producer', () => {
    expect(kafkaCodeGenerators.python.generate(options)).toMatchInlineSnapshot(`
      "# pip install confluent-kafka
      import os

      from confluent_kafka import Producer

      producer = Producer({
          "bootstrap.servers": "{{broker}}:9092,b2:9092",
          "client.id": "restura",
          "security.protocol": "SASL_SSL",
          "sasl.mechanisms": "SCRAM-SHA-256",
          "sasl.username": "alice",
          "sasl.password": os.environ["KAFKA_PASSWORD"],
          "acks": "all",
          "compression.type": "gzip",
      })

      def on_delivery(err, msg):
          if err:
              print("Delivery failed:", err)
          else:
              print(f"Delivered to {msg.topic()} [{msg.partition()}] @ {msg.offset()}")

      producer.produce(
          "orders",
          key="order-1",
          value="{\\"total\\":3}",
          headers={"source": "restura"},
          on_delivery=on_delivery,
      )
      producer.flush()
      "
    `);
  });

  it('generates a kcat command', () => {
    expect(kafkaCodeGenerators.kcat.generate(options)).toMatchInlineSnapshot(`
      "printf '%s' '{"total":3}' | \\
        kcat -P \\
        -b '{{broker}}:9092,b2:9092' \\
        -t 'orders' \\
        -X 'client.id=restura' \\
        -X 'security.protocol=SASL_SSL' \\
        -X 'sasl.mechanisms=SCRAM-SHA-256' \\
        -X 'sasl.username=alice' \\
        -X "sasl.password=$KAFKA_PASSWORD" \\
        -X acks=all \\
        -z 'gzip' \\
        -k 'order-1' \\
        -H 'source=restura'
      "
    `);
  });

  it('produces a tombstone as a NULL value, not an empty string', () => {
    const { value: _value, ...rest } = options;
    const tombstone = { ...rest, tombstone: true };
    expect(kafkaCodeGenerators.javascript.generate(tombstone)).toContain('value: null');
    expect(kafkaCodeGenerators.python.generate(tombstone)).toContain('value=None');
    const kcat = kafkaCodeGenerators.kcat.generate(tombstone);
    expect(kcat).toContain('-Z');
    expect(kcat.startsWith("printf '%s' '' |")).toBe(true);
  });

  it('reads OAuth tokens from the environment and comments unsupported mechanisms', () => {
    const oauth = kafkaCodeGenerators.javascript.generate({
      brokers: ['b:9092'],
      securityProtocol: 'SASL_SSL',
      sasl: { mechanism: 'OAUTHBEARER' },
      topic: 't',
    });
    expect(oauth).toContain('process.env.KAFKA_OAUTH_TOKEN');
    const iam = kafkaCodeGenerators.python.generate({
      brokers: ['b:9092'],
      securityProtocol: 'SASL_SSL',
      sasl: { mechanism: 'AWS_MSK_IAM' },
      topic: 't',
    });
    expect(iam).toContain('AWS_MSK_IAM');
    expect(iam).not.toContain('sasl.password');
  });
});

describe('MQTT code generators', () => {
  const options = {
    brokerUrl: 'mqtts://{{host}}:8883',
    clientId: 'restura-1',
    protocolVersion: 5 as const,
    username: 'alice',
    hasPassword: true,
    keepalive: 30,
    cleanStart: true,
    topic: 'sensors/temp',
    payload: '{"c":21}',
    qos: 1 as const,
    retain: true,
    subscriptions: ['sensors/#'],
  };

  it('generates an mqtt.js client', () => {
    expect(mqttCodeGenerators.javascript.generate(options)).toMatchInlineSnapshot(`
      "// npm i mqtt
      import mqtt from 'mqtt';

      const client = mqtt.connect("mqtts://{{host}}:8883", {
        clientId: "restura-1",
        protocolVersion: 5,
        username: "alice",
        password: process.env.MQTT_PASSWORD,
        keepalive: 30,
        clean: true,
      });

      client.on('connect', () => {
        console.log('Connected');
        client.subscribe("sensors/#", { qos: 1 });
        client.publish("sensors/temp", "{\\"c\\":21}", { qos: 1, retain: true });
      });

      client.on('message', (topic, message) => {
        console.log('Received:', topic, message.toString());
      });

      client.on('error', (err) => console.error('Error:', err));
      "
    `);
  });

  it('generates a paho-mqtt client', () => {
    expect(mqttCodeGenerators.python.generate(options)).toMatchInlineSnapshot(`
      "# pip install paho-mqtt
      import os

      import paho.mqtt.client as mqtt

      client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="restura-1", protocol=mqtt.MQTTv5)
      client.tls_set()
      client.username_pw_set("alice", os.environ["MQTT_PASSWORD"])


      def on_connect(client, userdata, flags, reason_code, properties):
          print("Connected:", reason_code)
          client.subscribe("sensors/#", qos=1)
          client.publish("sensors/temp", "{\\"c\\":21}", qos=1, retain=True)


      def on_message(client, userdata, msg):
          print("Received:", msg.topic, msg.payload.decode())


      client.on_connect = on_connect
      client.on_message = on_message
      client.connect("{{host}}", 8883, 30, clean_start=True)
      client.loop_forever()
      "
    `);
  });

  it('generates a mosquitto_pub command', () => {
    expect(mqttCodeGenerators.mosquitto.generate(options)).toMatchInlineSnapshot(`
      "mosquitto_pub \\
        -h '{{host}}' \\
        -p 8883 \\
        -V mqttv5 \\
        -i 'restura-1' \\
        -u 'alice' \\
        -P "$MQTT_PASSWORD" \\
        -k 30 \\
        --capath /etc/ssl/certs \\
        -t 'sensors/temp' \\
        -m '{"c":21}' \\
        -q 1 \\
        -r
      "
    `);
  });

  it('uses the websocket transport and path for ws:// brokers', () => {
    const code = mqttCodeGenerators.python.generate({
      brokerUrl: 'ws://broker.example:8080/mqtt',
      protocolVersion: 4,
      topic: 't',
    });
    expect(code).toContain('transport="websockets"');
    expect(code).toContain('client.ws_set_options(path="/mqtt")');
    expect(code).toContain('client.connect("broker.example", 8080');
    expect(code).toContain('mqtt.MQTTv311');
  });
});
