import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from './table';

type DataTableProps<Row> = {
  label: string;
  data: Row[];
  columns: ColumnDef<Row>[];
  empty: string;
};

export function DataTable<Row>({ label, data, columns, empty }: DataTableProps<Row>) {
  const table = useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() });
  const { rows } = table.getRowModel();
  return (
    <Table className="border-y">
      <TableCaption className="sr-only">{label}</TableCaption>
      <TableHeader className="bg-muted/50">
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => (
              <TableHead key={header.id} colSpan={header.colSpan} scope="col">
                {!header.isPlaceholder && flexRender(header.column.columnDef.header, header.getContext())}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            {row.getVisibleCells().map((cell) => <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>)}
          </TableRow>
        ))}
        {rows.length === 0 && <TableRow><TableCell colSpan={columns.length} className="h-20 whitespace-normal text-muted-foreground">{empty}</TableCell></TableRow>}
      </TableBody>
    </Table>
  );
}
