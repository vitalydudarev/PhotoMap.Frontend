import {Component, ElementRef, afterNextRender, input, output, viewChild} from '@angular/core';

import {ButtonDirective} from '../button/button.directive';

let nextId = 0;

/**
 * A small modal that asks before a destructive action. It opens as soon as it is shown, and reports every way it is
 * closed: its buttons, Escape, or a click outside it.
 */
@Component({
  selector: 'app-confirm-dialog',
  templateUrl: './confirm-dialog.component.html',
  styleUrl: './confirm-dialog.component.scss',
  imports: [ButtonDirective],
})
export class ConfirmDialogComponent {
  readonly heading = input.required<string>();
  readonly message = input.required<string>();
  readonly confirmLabel = input('Delete');
  readonly cancelLabel = input('Cancel');

  /** The user agreed to the action. */
  readonly confirmed = output<void>();

  /** The dialog was closed, whichever way. */
  readonly closed = output<void>();

  readonly titleId = `app-confirm-title-${nextId++}`;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;

      dialog.addEventListener('click', (event) => this.onDialogClick(event));

      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    });
  }

  confirm(): void {
    this.confirmed.emit();
    this.close();
  }

  close(): void {
    const dialog = this.dialog().nativeElement;

    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
      this.closed.emit();
    }
  }

  /** A click on the backdrop lands on the dialog itself, outside of its box. */
  private onDialogClick(event: MouseEvent): void {
    const dialog = this.dialog().nativeElement;
    const box = dialog.getBoundingClientRect();
    const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;

    if (event.target === dialog && outside) {
      this.close();
    }
  }
}
