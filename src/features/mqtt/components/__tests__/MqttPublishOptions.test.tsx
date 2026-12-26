import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PUBLISH_SETTINGS, MqttPublishProperties } from '../MqttPublishOptions';

describe('MqttPublishOptions', () => {
  it('exposes the payload format indicator and topic alias (MQTT-5)', () => {
    const onChange = vi.fn();
    render(
      <MqttPublishProperties
        settings={DEFAULT_PUBLISH_SETTINGS}
        onChange={onChange}
        serverTopicAliasMaximum={10}
      />
    );
    expect(screen.getByText('Topic alias (1 to 10)')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Mark the payload as UTF-8 text'));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_PUBLISH_SETTINGS,
      payloadFormatIndicator: true,
    });
  });
});
