import type { ReactNode } from "react";
import {
  Box,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from "@mui/material";
import type { CsvTable } from "./csv.domain.ts";
import { ViewerNotice } from "./ViewerNotice.view.tsx";

export function CsvView({ table }: { readonly table: CsvTable | null }): ReactNode {
  if (table === null) return <ViewerNotice text="No data" />;
  return (
    <Box
      sx={{
        flex: 1,
        overflow: "auto",
        p: 2,
      }}
    >
      <TableContainer component={Paper} sx={{ maxHeight: "100%" }}>
        <Table stickyHeader size="small">
          <TableHead>
            <TableRow>
              {table.header.map((header, index) => (
                <TableCell
                  key={index}
                  sx={{
                    fontWeight: "bold",
                    bgcolor: "background.paper",
                    whiteSpace: "nowrap",
                  }}
                >
                  {header}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {table.rows.map((row, rowIndex) => (
              <TableRow
                key={rowIndex}
                sx={{ "&:nth-of-type(odd)": { bgcolor: "action.hover" } }}
              >
                {row.map((cell, cellIndex) => (
                  <TableCell key={cellIndex} sx={{ whiteSpace: "nowrap" }}>
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
}
