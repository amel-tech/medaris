import type { HocaUnvan } from "@medaris/utils/src/hoca-unvan.js";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { HOCA_UNVAN_PROPERTY } from "../../course/dto/course-response.dto";

export class MadrasahCourseMuderrisResponse {
  @ApiProperty() name!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) title!: string | null;
  @ApiPropertyOptional(HOCA_UNVAN_PROPERTY) unvan!: HocaUnvan | null;
  @ApiProperty() isImam!: boolean;
}

export class MadrasahCourseResponse {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  category!: string | null;
  @ApiProperty({ example: 215 }) coverHue!: number;
  @ApiProperty({
    description:
      '"Yüz yüze" (MDRS-283): the course\'s sessions are held in person. A public label.',
  })
  inPerson!: boolean;
  @ApiProperty() koskId!: string;
  @ApiProperty() koskName!: string;
  @ApiProperty({ type: [MadrasahCourseMuderrisResponse] })
  muderris!: MadrasahCourseMuderrisResponse[];
  @ApiPropertyOptional({
    enum: ["PENDING", "ENROLLED", "COMPLETED"],
    nullable: true,
    description:
      "The caller's own enrollment in the course; null with no token or no enrollment.",
  })
  enrollmentStatus!: "PENDING" | "ENROLLED" | "COMPLETED" | null;
  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description:
      "The earliest session of the course that is still ahead; null when none is scheduled. The meeting link is never part of this response.",
  })
  nextSessionAt!: Date | null;
}

export class MadrasahKoskRefResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class MadrasahHeadMuderrisResponse {
  @ApiProperty({
    type: String,
    nullable: true,
    description: "The account's id; null for a caller with no token.",
  })
  id!: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Display name from the users table; null while that person has never signed in.",
  })
  name!: string | null;
  @ApiProperty({ description: "How many of the medrese's courses they teach" })
  courseCount!: number;
}

export class MadrasahOverviewResponse {
  @ApiPropertyOptional({ type: MadrasahHeadMuderrisResponse, nullable: true })
  headMuderris!: MadrasahHeadMuderrisResponse | null;
  @ApiProperty({ type: [MadrasahCourseResponse] })
  courses!: MadrasahCourseResponse[];
  @ApiProperty({
    type: [MadrasahKoskRefResponse],
    description: "Only the köşks the medrese has a listed course in",
  })
  kosks!: MadrasahKoskRefResponse[];
}
