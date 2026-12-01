// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ColorSwatchPicker, DEFAULT_SWATCHES } from './ColorSwatchPicker';

describe('ColorSwatchPicker Component', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('renders default swatches, active color chip, and allows selecting a preset color', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="orange" onChange={handleChange} label="Color for Latin" />);

    expect(screen.getByText('Color for Latin')).toBeInTheDocument();
    expect(screen.getByTestId('active-color-chip')).toHaveTextContent(/ORANGE/i);
    expect(screen.getByRole('button', { name: /RGB COLOR PLATE/i })).toBeInTheDocument();

    const blueButton = screen.getByRole('button', { name: /BLUE/i });
    fireEvent.click(blueButton);
    expect(handleChange).toHaveBeenCalledWith('blue');
  });

  it('supports adding a new custom color by hex code and saving it to swatches', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="green" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));

    const hexInput = screen.getByPlaceholderText('#FF5500');
    fireEvent.change(hexInput, { target: { value: '#9C27B0' } });

    // Live sync applies the valid hex immediately
    expect(handleChange).toHaveBeenCalledWith('#9C27B0');

    const saveButton = screen.getByRole('button', { name: /SAVE COLOR/i });
    fireEvent.click(saveButton);

    expect(handleChange).toHaveBeenLastCalledWith('#9C27B0');
    expect(screen.getByRole('button', { name: /^#9C27B0$/i })).toBeInTheDocument();
  });

  it('supports entering an rgb(r, g, b) code and converts it cleanly to canonical hex', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="orange" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));

    const codeInput = screen.getByPlaceholderText('#FF5500');
    fireEvent.change(codeInput, { target: { value: 'rgb(117, 7, 22)' } });

    expect(handleChange).toHaveBeenCalledWith('#750716');
    expect(screen.getByLabelText('Red channel')).toHaveValue(117);
    expect(screen.getByLabelText('Green channel')).toHaveValue(7);
    expect(screen.getByLabelText('Blue channel')).toHaveValue(22);

    // Live badge preview switches to light text for dark maroon
    const previewBadge = screen.getByTestId('rgb-preview-badge');
    expect(previewBadge.style.color).toBe('var(--text-1)');
  });

  it('updates color live when clicking on the 2D RGB saturation-brightness plate and Hue rainbow bar', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="#FF0000" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));

    const svPlate = screen.getByTestId('rgb-sv-plate');
    vi.spyOn(svPlate, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });

    // Click top-left corner -> S=0, V=1 => pure white #FFFFFF
    fireEvent(svPlate, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    expect(handleChange).toHaveBeenLastCalledWith('#FFFFFF');

    // Drag to top-right corner -> S=1, V=1 => pure hue #FF0000
    fireEvent(svPlate, new MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 0 }));
    fireEvent(svPlate, new MouseEvent('pointerup', { bubbles: true, clientX: 200, clientY: 0 }));
    expect(handleChange).toHaveBeenLastCalledWith('#FF0000');

    // Move Hue bar to 1/3 width (120deg -> pure green #00FF00)
    const hueBar = screen.getByTestId('rgb-hue-bar');
    vi.spyOn(hueBar, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 360,
      height: 44,
      right: 360,
      bottom: 44,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });

    fireEvent(hueBar, new MouseEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 22 }));
    expect(handleChange).toHaveBeenLastCalledWith('#00FF00');
  });

  it('updates color live when editing individual R, G, and B numeric inputs and supports keyboard navigation', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="#000000" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));

    fireEvent.change(screen.getByLabelText('Red channel'), { target: { value: '18' } });
    expect(handleChange).toHaveBeenLastCalledWith('#120000');

    fireEvent.change(screen.getByLabelText('Green channel'), { target: { value: '52' } });
    expect(handleChange).toHaveBeenLastCalledWith('#123400');

    fireEvent.change(screen.getByLabelText('Blue channel'), { target: { value: '86' } });
    expect(handleChange).toHaveBeenLastCalledWith('#123456');
    expect(screen.getByPlaceholderText('#FF5500')).toHaveValue('#123456');

    // Keyboard arrow key on Hue bar shifts hue live
    const hueBar = screen.getByTestId('rgb-hue-bar');
    fireEvent.keyDown(hueBar, { key: 'ArrowRight' });
    expect(handleChange).toHaveBeenCalledTimes(4);
  });

  it('shows a helpful validation error when saving an invalid color code', () => {
    const handleChange = vi.fn();
    render(<ColorSwatchPicker value="orange" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));
    fireEvent.change(screen.getByPlaceholderText('#FF5500'), { target: { value: 'not-a-hex' } });
    fireEvent.click(screen.getByRole('button', { name: /SAVE COLOR/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/valid hex|rgb/i);
    expect(handleChange).not.toHaveBeenCalled();
  });

  it('allows removing a saved custom color and falls back to the first default swatch', () => {
    const handleChange = vi.fn();
    const { rerender } = render(<ColorSwatchPicker value="green" onChange={handleChange} />);

    fireEvent.click(screen.getByRole('button', { name: /RGB COLOR PLATE/i }));
    fireEvent.change(screen.getByPlaceholderText('#FF5500'), { target: { value: '#E91E63' } });
    fireEvent.click(screen.getByRole('button', { name: /SAVE COLOR/i }));

    expect(screen.getByRole('button', { name: /^#E91E63$/i })).toBeInTheDocument();

    rerender(<ColorSwatchPicker value="#E91E63" onChange={handleChange} />);

    const removeBtn = screen.getByLabelText('Remove color #E91E63');
    fireEvent.click(removeBtn);

    expect(screen.queryByRole('button', { name: /^#E91E63$/i })).not.toBeInTheDocument();
    expect(handleChange).toHaveBeenCalledWith(DEFAULT_SWATCHES[0].key);
  });
});
