import {Component, ElementRef, OnInit, afterNextRender, input, output, signal, viewChild} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Album} from 'src/app/core/models/album.model';
import {ButtonDirective} from 'src/app/shared/ui/button/button.directive';

let nextId = 0;

/**
 * A small modal for naming an album group, or for picking the albums that go into one: it opens as soon as it is
 * shown, and reports every way it is closed: its buttons, Escape, or a click outside it.
 */
@Component({
  selector: 'app-album-group-dialog',
  templateUrl: './album-group-dialog.component.html',
  styleUrl: './album-group-dialog.component.scss',
  imports: [ButtonDirective, FormsModule],
})
export class AlbumGroupDialogComponent implements OnInit {
  readonly heading = input.required<string>();
  readonly confirmLabel = input.required<string>();

  /** Naming the group, or picking its albums. */
  readonly mode = input<'name' | 'albums'>('name');

  /** The name to start from, when the group is renamed. */
  readonly initialName = input('');

  /** The albums to pick among, when albums are picked. */
  readonly albums = input<readonly Album[]>([]);

  /** The albums already in the group, ticked at the start. */
  readonly selectedAlbumIds = input<readonly string[]>([]);

  /** The name given to the group. */
  readonly nameSaved = output<string>();

  /** The IDs of the albums picked for the group. */
  readonly albumsSaved = output<string[]>();

  /** The dialog was closed, whichever way. */
  readonly closed = output<void>();

  readonly titleId = `app-album-group-title-${nextId++}`;

  readonly name = signal('');
  readonly selected = signal<ReadonlySet<string>>(new Set());

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  ngOnInit(): void {
    this.name.set(this.initialName());
    this.selected.set(new Set(this.selectedAlbumIds()));
  }

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;

      dialog.addEventListener('click', (event) => this.onDialogClick(event));

      if (this.mode() === 'name') {
        dialog.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      }

      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    });
  }

  /** Whether the album is ticked as one of the group's. */
  isSelected(album: Album): boolean {
    return this.selected().has(album.id);
  }

  /** Ticks the album as one of the group's, or unticks it. */
  toggle(album: Album): void {
    const selected = new Set(this.selected());

    if (selected.has(album.id)) {
      selected.delete(album.id);
    } else {
      selected.add(album.id);
    }

    this.selected.set(selected);
  }

  /** Whether the dialog can be saved: a name picked albums alike needs something in it. */
  get canSave(): boolean {
    return this.mode() === 'name' ? this.name().trim().length > 0 : true;
  }

  save(): void {
    if (this.mode() === 'name') {
      this.nameSaved.emit(this.name().trim());
    } else {
      this.albumsSaved.emit([...this.selected()]);
    }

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
