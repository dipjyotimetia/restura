import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

function Harness({ focusOnClose = false }: { focusOnClose?: boolean }) {
  const [open, setOpen] = useState<'none' | 'form' | 'next' | 'confirm'>('none');
  const [confirmInside, setConfirmInside] = useState(false);
  return (
    <>
      <input
        aria-label="URL"
        onKeyDown={(event) => {
          if (event.key === 'F2') setOpen('form');
          if (event.key === 'F4') setOpen('confirm');
        }}
      />
      <input aria-label="Other" id="other" />
      <DropdownMenu>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen('confirm')}>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ContextMenu>
        <ContextMenuTrigger>
          <button type="button">Row</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => setOpen('confirm')}>Remove</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Dialog open={open === 'form'} onOpenChange={() => setOpen('none')}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (!focusOnClose) return;
            event.preventDefault();
            document.getElementById('other')?.focus();
          }}
        >
          <DialogTitle>Form</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          <input aria-label="Name" autoFocus />
          <button type="button" onClick={() => setOpen('next')}>
            Go on
          </button>
          <button type="button" onClick={() => setConfirmInside(true)}>
            Ask
          </button>
          <ConfirmDialog
            open={confirmInside}
            onOpenChange={setConfirmInside}
            title="Sure?"
            description="Inside"
            onConfirm={() => undefined}
          />
        </DialogContent>
      </Dialog>
      <Dialog open={open === 'next'} onOpenChange={() => setOpen('none')}>
        <DialogContent>
          <DialogTitle>Next</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={open === 'confirm'}
        onOpenChange={() => setOpen('none')}
        title="Delete?"
        description="Gone for good"
        onConfirm={() => undefined}
      />
    </>
  );
}

const url = () => screen.getByLabelText('URL');

describe('closing a dialog returns the focus', () => {
  it('without popping up the tooltip of the button that gets it', async () => {
    const WithTooltip = () => {
      const [open, setOpen] = useState(false);
      return (
        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger onKeyDown={() => setOpen(true)}>Report</TooltipTrigger>
            <TooltipContent>Report a bug</TooltipContent>
          </Tooltip>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Form</DialogTitle>
              <DialogDescription>A form</DialogDescription>
            </DialogContent>
          </Dialog>
        </TooltipProvider>
      );
    };
    render(<WithTooltip />);
    const button = screen.getByRole('button', { name: 'Report' });
    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await userEvent.keyboard('x');
    expect(screen.getByRole('dialog', { name: 'Form' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button).toHaveFocus());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('to the field that had it, past an autoFocus field', async () => {
    render(<Harness />);
    await userEvent.click(url());
    await userEvent.keyboard('{F2}');
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(url()).toHaveFocus());
    await userEvent.keyboard('{F4}{Escape}');
    await waitFor(() => expect(url()).toHaveFocus());
  });

  it('to the opener of the first dialog when it handed over to a second one', async () => {
    render(<Harness />);
    await userEvent.click(url());
    await userEvent.keyboard('{F2}');
    await userEvent.click(screen.getByRole('button', { name: 'Go on' }));
    expect(screen.getByRole('dialog', { name: 'Next' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(url()).toHaveFocus());
  });

  it('into the outer dialog when a nested one closes', async () => {
    render(<Harness />);
    await userEvent.click(url());
    await userEvent.keyboard('{F2}');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus());
  });

  it('to the menu button after a menu item opened it', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Menu' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Menu' })).toHaveFocus());
  });

  it('to the row whose context menu opened it', async () => {
    render(<Harness />);
    const row = screen.getByRole('button', { name: 'Row' });
    row.focus();
    await userEvent.pointer({ keys: '[MouseRight]', target: row });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('nowhere else when the caller placed it', async () => {
    render(<Harness focusOnClose />);
    await userEvent.click(url());
    await userEvent.keyboard('{F2}{Escape}');
    await waitFor(() => expect(screen.getByLabelText('Other')).toHaveFocus());
  });

  it('leaves the focus alone when nothing had it', async () => {
    const view = render(<ConfirmDialog open={false} {...props} />);
    view.rerender(<ConfirmDialog open {...props} />);
    view.rerender(<ConfirmDialog open={false} {...props} />);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.body).toHaveFocus();
  });
});

const props = {
  onOpenChange: () => undefined,
  title: 'T',
  description: 'D',
  onConfirm: () => undefined,
};
