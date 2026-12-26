import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PUBLISH_SETTINGS,
  MqttPayloadFormatField,
  MqttPublishProperties,
} from '../MqttPublishOptions';

vi.mock('@/components/ui/select', async () => {
  const mod = await import('./selectMock');
  return mod.nativeSelectModule;
});

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('MqttPublishOptions branches', () => {
  it('changes the payload format', () => {
    const onChange = vi.fn();
    render(<MqttPayloadFormatField value="text" onChange={onChange} />);
    change(screen.getByRole('combobox'), 'hex');
    expect(onChange).toHaveBeenCalledWith('hex');
  });

  it('waits for a request timeout that is more than 0', () => {
    const onChange = vi.fn();
    render(
      <MqttPublishProperties
        settings={DEFAULT_PUBLISH_SETTINGS}
        onChange={onChange}
        serverTopicAliasMaximum={undefined}
      />
    );
    const field = screen.getByLabelText('Request timeout (ms)');
    change(field, '0');
    expect(onChange).not.toHaveBeenCalled();
    change(field, '250');
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PUBLISH_SETTINGS,
      requestTimeoutMs: 250,
    });
  });

  it('edits every v5 property and normalises empty values to undefined', () => {
    const onChange = vi.fn();
    render(
      <MqttPublishProperties
        settings={{
          format: 'text',
          requestTimeoutMs: 5000,
          contentType: 'a/b',
          messageExpiryInterval: 3,
          topicAlias: 2,
          responseTopic: 'r',
          correlationData: 'c',
          payloadFormatIndicator: true,
        }}
        onChange={onChange}
        serverTopicAliasMaximum={0}
      />
    );
    const last = () => onChange.mock.calls.at(-1)?.[0];
    expect(screen.getByText('Topic alias')).toBeTruthy();
    change(screen.getByDisplayValue('a/b'), 'x/y');
    expect(last().contentType).toBe('x/y');
    change(screen.getByDisplayValue('a/b'), '');
    expect(last().contentType).toBeUndefined();
    change(screen.getByDisplayValue('3'), '9');
    expect(last().messageExpiryInterval).toBe(9);
    change(screen.getByDisplayValue('3'), '');
    expect(last().messageExpiryInterval).toBeUndefined();
    change(screen.getByDisplayValue('2'), '4');
    expect(last().topicAlias).toBe(4);
    change(screen.getByDisplayValue('r'), 'rr');
    expect(last().responseTopic).toBe('rr');
    change(screen.getByDisplayValue('r'), '');
    expect(last().responseTopic).toBeUndefined();
    change(screen.getByDisplayValue('c'), 'cc');
    expect(last().correlationData).toBe('cc');
    change(screen.getByDisplayValue('c'), '');
    expect(last().correlationData).toBeUndefined();
    change(screen.getByDisplayValue('5000'), '250');
    expect(last().requestTimeoutMs).toBe(250);
    // payload format indicator currently on -> off clears it
    fireEvent.click(screen.getByLabelText('Mark the payload as UTF-8 text'));
    expect(last().payloadFormatIndicator).toBeUndefined();
    expect(screen.getByRole('button', { name: 'About Topic alias' })).toBeTruthy();
  });

  it('shows defaults when no optional values are set', () => {
    render(
      <MqttPublishProperties
        settings={DEFAULT_PUBLISH_SETTINGS}
        onChange={vi.fn()}
        serverTopicAliasMaximum={5}
      />
    );
    expect(screen.getByText('Topic alias (1 to 5)')).toBeTruthy();
    expect(screen.getByLabelText('Response topic')).toHaveAttribute(
      'placeholder',
      'Automatic for a request'
    );
    expect(screen.getByDisplayValue('10000')).toBeTruthy();
  });
});
