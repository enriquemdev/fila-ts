'use client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Field,
  FieldLabel,
  Input,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@fila-ts/react';
import { CopyIcon, MoreHorizontalIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { Demo, Section } from './section';

export function OverlaysSection() {
  return (
    <Section
      id="overlays"
      title="Overlays"
      description="Modal actions (dialog, confirm), slide-overs (sheet), menus, popovers and toasts."
    >
      <Demo label="Dialogs">
        <Dialog>
          <DialogTrigger render={<Button variant="outline" />}>Edit customer</DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Edit customer</DialogTitle>
              <DialogDescription>A modal form action (Filament's modal actions).</DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="kit-dialog-name">Name</FieldLabel>
              <Input id="kit-dialog-name" defaultValue="Ada Lovelace" />
            </Field>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
              <DialogClose render={<Button />} onClick={() => toast.success('Customer saved')}>
                Save
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="destructive" />}>
            Delete order
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete order ORD-0042?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes the order and its items.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => toast.error('Order deleted (demo)')}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <Sheet>
          <SheetTrigger render={<Button variant="outline" />}>Open sheet</SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
              <SheetDescription>
                Slide-over panel, also used by the mobile sidebar.
              </SheetDescription>
            </SheetHeader>
            <div className="px-4">
              <Field>
                <FieldLabel htmlFor="kit-sheet-search">Reference</FieldLabel>
                <Input id="kit-sheet-search" placeholder="ORD-…" />
              </Field>
            </div>
            <SheetFooter>
              <Button>Apply</Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </Demo>
      <Demo label="Menus, popover and toasts">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon" />}>
            <MoreHorizontalIcon />
            <span className="sr-only">Row actions</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Order ORD-0042</DropdownMenuLabel>
              <DropdownMenuItem>
                <PencilIcon />
                Edit
                <DropdownMenuShortcut>E</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem>
                <CopyIcon />
                Duplicate
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive">
              <Trash2Icon />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover>
          <PopoverTrigger render={<Button variant="outline" />}>Open popover</PopoverTrigger>
          <PopoverContent>
            <PopoverHeader>
              <PopoverTitle>Popover</PopoverTitle>
              <PopoverDescription>Anchored floating content.</PopoverDescription>
            </PopoverHeader>
          </PopoverContent>
        </Popover>
        <Button variant="secondary" onClick={() => toast('Default toast')}>
          Toast
        </Button>
        <Button variant="secondary" onClick={() => toast.success('Success toast')}>
          Success
        </Button>
        <Button variant="secondary" onClick={() => toast.error('Error toast')}>
          Error
        </Button>
      </Demo>
    </Section>
  );
}
