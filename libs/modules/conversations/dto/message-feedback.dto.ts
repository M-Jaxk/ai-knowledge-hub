import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class MessageFeedbackDto {
  @ApiProperty({ enum: ['LIKE', 'DISLIKE'] })
  @IsIn(['LIKE', 'DISLIKE'])
  value!: 'LIKE' | 'DISLIKE';
}
